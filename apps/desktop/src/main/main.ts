import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { app, BrowserWindow } from 'electron';

import { resolveAppIconPath } from './app-icon';
import { createCommandRunner } from './command-runner';
import { createDaemonHealthProbe } from './daemon-health';
import { createDaemonMonitor } from './daemon-monitor';
import { createShellStateBroadcast, registerShellIpc } from './ipc';
import { createModuleViewHost, SHELL_BACKGROUND } from './module-views';
import { createFileSettingsStore } from './settings-store';
import { ShellController } from './shell-controller';
import { shortcutToCommand } from './shortcuts';
import { createToolResolver } from './tool-resolver';
import type { ModuleId } from '../shared/shell-contract';
import { DEFAULT_WINDOW } from '../shared/shell-contract';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const PRELOAD_PATH = path.join(moduleDir, '../preload/preload.js');
const RENDERER_INDEX_PATH = path.join(moduleDir, '../renderer/index.html');
const RENDERER_DEV_URL = process.env.ELECTRON_RENDERER_URL;

function appIconPath(): string {
  return resolveAppIconPath({
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
  });
}

function applyDevDockIcon(): void {
  if (process.platform !== 'darwin' || app.isPackaged) return;
  app.dock?.setIcon(appIconPath());
}

function createMainWindow(): void {
  const win = new BrowserWindow({
    width: DEFAULT_WINDOW.width,
    height: DEFAULT_WINDOW.height,
    minWidth: DEFAULT_WINDOW.minWidth,
    minHeight: DEFAULT_WINDOW.minHeight,
    title: 'Chatroom',
    icon: appIconPath(),
    backgroundColor: SHELL_BACKGROUND,
    show: false,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  win.once('ready-to-show', () => win.show());

  const store = createFileSettingsStore(app.getPath('userData'));
  let controller: ShellController | null = null;
  const host = createModuleViewHost(
    win,
    (module: ModuleId) => {
      const settings = controller?.getState().settings;
      return module === 'chatroom' ? (settings?.chatroomUrl ?? '') : (settings?.daemonUrl ?? '');
    },
    {
      onLoadFinished: (module) => controller?.onLoadFinished(module),
      onLoadFailed: (module, error) => controller?.onLoadFailed(module, error),
      onShortcutInput: (input) => {
        const command = shortcutToCommand(input, process.platform);
        if (command) void controller?.runCommand(command);
      },
    }
  );

  const daemon = createDaemonMonitor({
    commands: createCommandRunner(),
    tools: createToolResolver(),
    health: createDaemonHealthProbe(),
    signedInUser: { read: () => host.readChatroomUserId() },
    platform: process.platform,
  });

  controller = new ShellController({
    host,
    store,
    getContentSize: () => {
      const bounds = win.getContentBounds();
      return { width: bounds.width, height: bounds.height };
    },
    onChange: createShellStateBroadcast(() => (win.isDestroyed() ? null : win.webContents)),
    daemon,
    platform: process.platform,
  });

  registerShellIpc(controller);

  win.webContents.on('before-input-event', (event, input) => {
    const command = shortcutToCommand(
      {
        type: input.type === 'keyUp' ? 'keyUp' : 'keyDown',
        key: input.key,
        control: input.control,
        meta: input.meta,
        alt: input.alt,
        shift: input.shift,
      },
      process.platform
    );
    if (!command) return;
    event.preventDefault();
    void controller?.runCommand(command);
  });

  const syncBounds = () => controller?.onResize();
  win.on('resize', syncBounds);
  win.on('maximize', syncBounds);
  win.on('unmaximize', syncBounds);
  win.on('enter-full-screen', syncBounds);
  win.on('leave-full-screen', syncBounds);

  if (RENDERER_DEV_URL) {
    void win.loadURL(RENDERER_DEV_URL);
  } else {
    void win.loadFile(RENDERER_INDEX_PATH);
  }

  controller.init();
}

void app.whenReady().then(() => {
  applyDevDockIcon();
  createMainWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
