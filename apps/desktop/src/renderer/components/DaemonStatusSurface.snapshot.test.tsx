// @vitest-environment node
import type { DaemonStatusSnapshot } from '@workspace/shared/domain/daemon-lifecycle';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { DaemonStatusSurface } from './DaemonStatusSurface';
import type { DaemonSurfaceActions } from '../../shared/daemon-contract';

vi.mock('lucide-react', () => {
  const makeIcon = (name: string) => (props: Record<string, unknown>) => (
    <svg
      data-icon={name}
      className={props.className as string | undefined}
      aria-hidden={props['aria-hidden'] as boolean | undefined}
    />
  );
  return {
    AlertCircle: makeIcon('AlertCircle'),
    Check: makeIcon('Check'),
    Copy: makeIcon('Copy'),
    ExternalLink: makeIcon('ExternalLink'),
    Loader2: makeIcon('Loader2'),
    RefreshCw: makeIcon('RefreshCw'),
    RotateCw: makeIcon('RotateCw'),
    Settings: makeIcon('Settings'),
    SquareTerminal: makeIcon('SquareTerminal'),
  };
});

const noopActions: DaemonSurfaceActions = {
  refresh: () => undefined,
  start: () => undefined,
  restart: () => undefined,
  update: () => undefined,
  openUrl: () => undefined,
  openSettings: () => undefined,
};

const BASE: DaemonStatusSnapshot = {
  state: 'installed_and_stopped',
  daemonUrl: 'http://127.0.0.1:18765',
  daemonUrlIssue: null,
  cliVersion: '1.187.1',
  daemonVersion: null,
  daemonPid: null,
  latestVersion: '1.187.2',
  ownerUserId: 'user-1',
  machineOwnership: 'owned',
  inAppActions: true,
  prerequisites: [],
  failure: null,
  restart: { count: 0, lastRestartAt: null, consecutive: 0, limit: 5 },
  actions: { canStart: true, canRestart: false, canUpdate: false },
};

describe('DaemonStatusSurface target markup', () => {
  it('matches the installed_and_stopped target markup', async () => {
    const html = renderToStaticMarkup(
      <DaemonStatusSurface snapshot={BASE} daemonAction={null} actions={noopActions} />
    );
    await expect(html).toMatchFileSnapshot(
      './__snapshots__/daemon-status-installed-and-stopped.html'
    );
  });

  it('matches the running_and_current target markup with a restart notice', async () => {
    const html = renderToStaticMarkup(
      <DaemonStatusSurface
        snapshot={{
          ...BASE,
          state: 'running_and_current',
          daemonVersion: '1.187.1',
          daemonPid: 4821,
          latestVersion: '1.187.1',
          restart: {
            count: 2,
            lastRestartAt: Date.UTC(2027, 0, 2, 1, 22, 31),
            consecutive: 1,
            limit: 5,
          },
          actions: { canStart: false, canRestart: true, canUpdate: false },
        }}
        daemonAction={null}
        actions={noopActions}
      />
    );
    await expect(html).toMatchFileSnapshot(
      './__snapshots__/daemon-status-running-with-restart-notice.html'
    );
  });
});
