import { useEffect, useMemo, useState } from 'react';

import type {
  DesktopDaemonApi,
  DesktopShellApi,
  ModuleId,
  SaveSettingsResponse,
  SettingsValues,
  ShellState,
} from '../../shared/shell-contract';

export type ShellActions = DesktopDaemonApi & {
  selectModule(module: ModuleId): Promise<void>;
  setSettingsOpen(open: boolean): Promise<void>;
  saveSettings(values: SettingsValues): Promise<SaveSettingsResponse>;
  retryModule(module: ModuleId): Promise<void>;
  openMachineEntry(): Promise<void>;
};

export function useShellState(api?: DesktopShellApi): {
  state: ShellState | null;
  actions: ShellActions;
} {
  const client = api ?? window.desktopShell;
  const [state, setState] = useState<ShellState | null>(null);

  useEffect(() => {
    let active = true;
    const accept = (next: ShellState) => {
      if (!active) return;
      setState((prev) => (prev !== null && prev.revision >= next.revision ? prev : next));
    };
    const unsubscribe = client.onStateChanged(accept);
    void client.getState().then(accept);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [client]);

  const actions = useMemo<ShellActions>(
    () => ({
      selectModule: (module) => client.setModule(module),
      setSettingsOpen: (open) => client.setSettingsOpen(open),
      saveSettings: (values) => client.saveSettings(values),
      retryModule: (module) => client.retryModule(module),
      openMachineEntry: () => client.openMachineEntry(),
      refreshDaemon: () => client.refreshDaemon(),
      startDaemon: () => client.startDaemon(),
      restartDaemon: () => client.restartDaemon(),
      updateDaemon: () => client.updateDaemon(),
      openExternal: (url) => client.openExternal(url),
    }),
    [client]
  );

  return { state, actions };
}
