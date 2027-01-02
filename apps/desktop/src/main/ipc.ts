import { ipcMain, shell } from 'electron';
import type { WebContents } from 'electron';

import { classifyWindowOpen } from './external-links';
import type { ShellController } from './shell-controller';
import { IPC } from '../shared/shell-contract';
import type { ModuleId, SaveSettingsResponse, ShellState } from '../shared/shell-contract';

/** Replaces any earlier handler on the channel, then registers the new one. */
function handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void {
  ipcMain.removeHandler(channel);
  ipcMain.handle(channel, listener);
}

function isModuleId(value: unknown): value is ModuleId {
  return value === 'chatroom' || value === 'machine';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalidField(field: 'chatroomUrl' | 'daemonUrl'): SaveSettingsResponse {
  return { ok: false, reason: 'invalid', field, code: 'URL_MALFORMED' };
}

/** Builds the controller `onChange` callback that pushes state to the host renderer. */
export function createShellStateBroadcast(
  getHostRenderer: () => WebContents | null
): (state: ShellState) => void {
  return (state) => {
    const hostRenderer = getHostRenderer();
    if (!hostRenderer || hostRenderer.isDestroyed()) return;
    hostRenderer.send(IPC.stateChanged, state);
  };
}

/**
 * Registers every shell IPC channel and forwards valid payloads to the controller.
 * A new window (macOS re-activate) builds a new controller, so each channel replaces
 * its earlier handler instead of failing on a second registration.
 */
export function registerShellIpc(controller: ShellController): void {
  handle(IPC.getState, () => controller.getState());

  handle(IPC.setModule, async (_event, module) => {
    if (!isModuleId(module)) return;
    await controller.setModule(module);
  });

  handle(IPC.setSettingsOpen, async (_event, payload) => {
    const open = isRecord(payload) ? payload.open : undefined;
    if (typeof open !== 'boolean') return;
    await controller.setSettingsOpen(open);
  });

  handle(IPC.saveSettings, (_event, payload): Promise<SaveSettingsResponse> => {
    const record = isRecord(payload) ? payload : {};
    const { chatroomUrl, daemonUrl } = record;
    if (typeof chatroomUrl !== 'string') return Promise.resolve(invalidField('chatroomUrl'));
    if (typeof daemonUrl !== 'string') return Promise.resolve(invalidField('daemonUrl'));
    return controller.saveSettings({ chatroomUrl, daemonUrl });
  });

  handle(IPC.retryModule, async (_event, module) => {
    if (!isModuleId(module)) return;
    await controller.retryModule(module);
  });

  handle(IPC.openMachineEntry, () => controller.openMachineEntry());

  handle(IPC.refreshDaemon, () => controller.refreshDaemon());
  handle(IPC.startDaemon, () => controller.startDaemon());
  handle(IPC.restartDaemon, () => controller.restartDaemon());
  handle(IPC.updateDaemon, () => controller.updateDaemon());

  handle(IPC.openExternal, async (_event, url) => {
    if (typeof url !== 'string' || classifyWindowOpen(url) !== 'open-external') return;
    try {
      await shell.openExternal(url);
    } catch {
      // The OS refused the URL; the renderer has no retry for an external open.
    }
  });
}
