import { contextBridge, ipcRenderer } from 'electron';

import { IPC } from '../shared/shell-contract';
import type { DesktopShellApi, ShellState } from '../shared/shell-contract';

const api: DesktopShellApi = {
  getState: () => ipcRenderer.invoke(IPC.getState),
  onStateChanged: (listener) => {
    const handler = (_event: unknown, state: ShellState) => listener(state);
    ipcRenderer.on(IPC.stateChanged, handler);
    return () => ipcRenderer.removeListener(IPC.stateChanged, handler);
  },
  setModule: (module) => ipcRenderer.invoke(IPC.setModule, module),
  setSettingsOpen: (open) => ipcRenderer.invoke(IPC.setSettingsOpen, { open }),
  saveSettings: (values) => ipcRenderer.invoke(IPC.saveSettings, values),
  retryModule: (module) => ipcRenderer.invoke(IPC.retryModule, module),
  openMachineEntry: () => ipcRenderer.invoke(IPC.openMachineEntry),
  refreshDaemon: () => ipcRenderer.invoke(IPC.refreshDaemon),
  startDaemon: () => ipcRenderer.invoke(IPC.startDaemon),
  restartDaemon: () => ipcRenderer.invoke(IPC.restartDaemon),
  updateDaemon: () => ipcRenderer.invoke(IPC.updateDaemon),
  openExternal: (url) => ipcRenderer.invoke(IPC.openExternal, url),
};

contextBridge.exposeInMainWorld('desktopShell', api);
