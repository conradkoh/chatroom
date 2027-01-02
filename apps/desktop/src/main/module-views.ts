import {
  DESKTOP_USER_ID_GLOBAL,
  parseUserIdMarker,
} from '@workspace/shared/domain/daemon-lifecycle';
import { shell, WebContentsView } from 'electron';
import type { BrowserWindow } from 'electron';

import { classifyNavigation, classifyWindowOpen } from './external-links';
import type { ModuleViewHost, ModuleViewHostEvents } from './module-view-host';
import { originOf } from '../shared/module-url';
import type { ModuleId } from '../shared/shell-contract';
import type { ViewBounds } from '../shared/shell-view';

/** Matches the `--chatroom-bg-primary` token value in the `.dark` token sheet. */
export const SHELL_BACKGROUND = '#09090b';

export function createModuleViewHost(
  win: BrowserWindow,
  getTargetUrl: (module: ModuleId) => string,
  events: ModuleViewHostEvents
): ModuleViewHost {
  const views = new Map<ModuleId, WebContentsView>();
  let bounds: ViewBounds = { x: 0, y: 0, width: 0, height: 0 };

  const ensureView = (module: ModuleId): WebContentsView => {
    const existing = views.get(module);
    if (existing) return existing;

    const view = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    view.setBackgroundColor(SHELL_BACKGROUND);
    win.contentView.addChildView(view);
    view.setBounds(bounds);
    view.setVisible(false);

    const contents = view.webContents;
    contents.on(
      'did-fail-load',
      (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
        if (!isMainFrame || errorCode === -3) return;
        events.onLoadFailed(module, { code: errorCode, description: errorDescription });
      }
    );
    contents.on('did-finish-load', () => {
      events.onLoadFinished(module);
    });
    contents.on('will-navigate', (details) => {
      const decision = classifyNavigation(originOf(getTargetUrl(module)) ?? '', details.url);
      if (decision === 'allow') return;
      details.preventDefault();
      if (decision === 'open-external') void shell.openExternal(details.url);
    });
    contents.setWindowOpenHandler((details) => {
      if (classifyWindowOpen(details.url) === 'open-external') {
        void shell.openExternal(details.url);
      }
      return { action: 'deny' };
    });
    contents.on('before-input-event', (_event, input) => {
      events.onShortcutInput({
        type: input.type === 'keyUp' ? 'keyUp' : 'keyDown',
        key: input.key,
        control: input.control,
        meta: input.meta,
        alt: input.alt,
        shift: input.shift,
      });
    });

    views.set(module, view);
    return view;
  };

  return {
    ensureView(module) {
      ensureView(module);
    },
    load(module, url) {
      const view = ensureView(module);
      void view.webContents.loadURL(url).catch(() => undefined);
    },
    setBounds(nextBounds) {
      bounds = nextBounds;
      for (const view of views.values()) view.setBounds(bounds);
    },
    setVisible(nextVisibleModule) {
      for (const [module, view] of views) view.setVisible(module === nextVisibleModule);
      if (nextVisibleModule === null) win.webContents.focus();
    },
    focus(module) {
      views.get(module)?.webContents.focus();
    },
    focusHostRenderer() {
      win.webContents.focus();
    },
    async readChatroomUserId() {
      const view = views.get('chatroom');
      if (view === undefined || view.webContents.isDestroyed()) return null;
      try {
        const markerKey = JSON.stringify(DESKTOP_USER_ID_GLOBAL);
        const value: unknown = await view.webContents.executeJavaScript(
          `window[${markerKey}] ?? null`,
          true
        );
        return parseUserIdMarker(value);
      } catch {
        return null;
      }
    },
  };
}
