import { Loader2 } from 'lucide-react';
import { useEffect, useRef } from 'react';

import { SHELL_COPY } from '../shared/shell-contract';
import type { DesktopShellApi } from '../shared/shell-contract';
import { resolveShellSurface, resolveVisibleModule } from '../shared/shell-view';
import { LoadingPanel } from './components/LoadingPanel';
import { MachineLauncher } from './components/MachineLauncher';
import { SettingsSurface } from './components/SettingsSurface';
import { SiteErrorPanel } from './components/SiteErrorPanel';
import { TopChrome } from './components/TopChrome';
import { useShellState } from './hooks/use-shell-state';

export function App({ api }: { api?: DesktopShellApi } = {}) {
  const { state, actions } = useShellState(api);
  const settingsWasOpen = useRef(false);

  // When Settings closes onto a non-ready surface, focus returns to the Settings button.
  useEffect(() => {
    if (!state) return;
    const wasOpen = settingsWasOpen.current;
    settingsWasOpen.current = state.settingsOpen;
    if (wasOpen && !state.settingsOpen && resolveVisibleModule(state) === null) {
      document.querySelector<HTMLButtonElement>('header button[aria-label="Settings"]')?.focus();
    }
  }, [state]);

  if (!state) {
    return (
      <div
        role="status"
        aria-label="Starting"
        className="flex h-dvh items-center justify-center bg-chatroom-bg-primary"
      >
        <Loader2
          className="size-6 animate-spin text-chatroom-text-muted motion-reduce:animate-none"
          aria-hidden="true"
        />
      </div>
    );
  }

  const surface = resolveShellSurface(state);

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-chatroom-bg-primary text-chatroom-text-primary">
      <TopChrome
        activeModule={state.activeModule}
        settingsOpen={state.settingsOpen}
        onSelectModule={(module) => void actions.selectModule(module)}
        onToggleSettings={() => void actions.setSettingsOpen(!state.settingsOpen)}
      />
      <main className="relative min-h-0 flex-1 overflow-hidden">
        {surface.kind === 'loading' && (
          <LoadingPanel
            label={
              surface.module === 'chatroom' ? SHELL_COPY.loadingChatroom : SHELL_COPY.loadingDaemon
            }
            targetUrl={surface.targetUrl}
          />
        )}
        {surface.kind === 'error' && (
          <SiteErrorPanel
            variant={surface.module}
            targetUrl={surface.targetUrl}
            error={surface.error}
            onRetry={() => void actions.retryModule(surface.module)}
            onOpenSettings={() => void actions.setSettingsOpen(true)}
          />
        )}
        {surface.kind === 'launcher' && (
          <MachineLauncher
            daemonUrl={state.settings.daemonUrl}
            onOpenDaemonUi={() => void actions.openMachineEntry()}
          />
        )}
        {surface.kind === 'settings' && (
          <SettingsSurface
            saved={state.settings}
            onSave={actions.saveSettings}
            onClose={() => void actions.setSettingsOpen(false)}
          />
        )}
      </main>
    </div>
  );
}
