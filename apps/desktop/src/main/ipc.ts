import { ipcMain } from 'electron';
import type { WebContents } from 'electron';

import type { ShellController } from './shell-controller';
import { IPC } from '../shared/shell-contract';
import type { ModuleId, SaveSettingsResponse, ShellState } from '../shared/shell-contract';

type SaveSettingsPayload = { chatroomUrl?: unknown; daemonUrl?: unknown };
type SettingsOpenPayload = { open?: unknown };

function isModuleId(value: unknown): value is ModuleId {
  return value === 'chatroom' || value === 'machine';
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

/** Registers every shell IPC channel and forwards valid payloads to the controller. */
export function registerShellIpc(controller: ShellController): void {
  ipcMain.handle(IPC.getState, () => controller.getState());

  ipcMain.handle(IPC.setModule, async (_event, module: unknown) => {
    if (!isModuleId(module)) return;
    await controller.setModule(module);
  });

  ipcMain.handle(IPC.setSettingsOpen, async (_event, payload: unknown) => {
    const open = (payload as SettingsOpenPayload | null)?.open;
    if (typeof open !== 'boolean') return;
    await controller.setSettingsOpen(open);
  });

  ipcMain.handle(IPC.saveSettings, (_event, payload: unknown): Promise<SaveSettingsResponse> => {
    const { chatroomUrl, daemonUrl } = (payload ?? {}) as SaveSettingsPayload;
    if (typeof chatroomUrl !== 'string') return Promise.resolve(invalidField('chatroomUrl'));
    if (typeof daemonUrl !== 'string') return Promise.resolve(invalidField('daemonUrl'));
    return controller.saveSettings({ chatroomUrl, daemonUrl });
  });

  ipcMain.handle(IPC.retryModule, async (_event, module: unknown) => {
    if (!isModuleId(module)) return;
    await controller.retryModule(module);
  });

  ipcMain.handle(IPC.openMachineEntry, () => controller.openMachineEntry());
}
