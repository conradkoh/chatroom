// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  createUnknownDaemonSnapshot,
  type DaemonStatusSnapshot,
} from '@workspace/shared/domain/daemon-lifecycle';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SiteErrorPanel } from './SiteErrorPanel';
import type { DaemonSurfaceActions } from '../../shared/daemon-contract';
import { SHELL_COPY } from '../../shared/shell-contract';

afterEach(() => {
  cleanup();
});

function daemonSnapshot(overrides: Partial<DaemonStatusSnapshot> = {}): DaemonStatusSnapshot {
  return {
    ...createUnknownDaemonSnapshot('http://127.0.0.1:18765', true),
    state: 'installed_and_stopped',
    cliVersion: '1.187.1',
    latestVersion: '1.187.2',
    ownerUserId: 'user-1',
    actions: { canStart: true, canRestart: false, canUpdate: false },
    ...overrides,
  };
}

function createActions(): DaemonSurfaceActions {
  return {
    refresh: vi.fn(),
    start: vi.fn(),
    restart: vi.fn(),
    update: vi.fn(),
    openUrl: vi.fn(),
    openSettings: vi.fn(),
  };
}

function renderPanel(
  overrides: {
    variant?: 'chatroom' | 'machine';
    targetUrl?: string;
    error?: { code: number; description: string } | null;
    daemon?: DaemonStatusSnapshot;
    onRetry?: () => void;
    onOpenSettings?: () => void;
  } = {}
) {
  const onRetry = overrides.onRetry ?? vi.fn();
  const onOpenSettings = overrides.onOpenSettings ?? vi.fn();
  render(
    <SiteErrorPanel
      variant={overrides.variant ?? 'chatroom'}
      targetUrl={overrides.targetUrl ?? 'http://localhost:3000'}
      error={
        overrides.error === undefined
          ? { code: -102, description: 'ERR_CONNECTION_REFUSED' }
          : overrides.error
      }
      daemon={overrides.daemon ?? daemonSnapshot()}
      daemonAction={null}
      daemonActions={createActions()}
      onRetry={onRetry}
      onOpenSettings={onOpenSettings}
    />
  );
  return { onRetry, onOpenSettings };
}

describe('SiteErrorPanel', () => {
  it('renders the chatroom title, target URL, error line and both actions without a daemon card', () => {
    const { onRetry, onOpenSettings } = renderPanel();

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Chatroom web app is unreachable' })
    ).toBeInTheDocument();
    expect(screen.getByText(SHELL_COPY.targetUrlLabel)).toBeInTheDocument();
    expect(screen.getByText('http://localhost:3000')).toBeInTheDocument();
    expect(screen.getByText('ERR_CONNECTION_REFUSED (-102)')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Daemon status' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: SHELL_COPY.retry }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: SHELL_COPY.openSettings }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('hides the error line when no error is present', () => {
    renderPanel({ error: null });

    expect(screen.queryByText('ERR_CONNECTION_REFUSED (-102)')).not.toBeInTheDocument();
    expect(screen.getByText('http://localhost:3000')).toBeInTheDocument();
  });

  it('renders the machine title, target URL and the daemon status card', () => {
    renderPanel({
      variant: 'machine',
      targetUrl: 'http://127.0.0.1:18765',
      daemon: daemonSnapshot({ state: 'installed_and_stopped' }),
    });

    expect(
      screen.getByRole('heading', { name: 'Daemon local web UI is unreachable' })
    ).toBeInTheDocument();
    expect(screen.getAllByText('http://127.0.0.1:18765').length).toBeGreaterThanOrEqual(2);
    const card = screen.getByRole('region', { name: 'Daemon status' });
    expect(card).toHaveTextContent('Daemon stopped');
    expect(screen.getByRole('button', { name: 'Start daemon' })).toBeInTheDocument();
  });

  it('passes the terminal guidance to the daemon status card', () => {
    renderPanel({
      variant: 'machine',
      targetUrl: 'http://127.0.0.1:18765',
      daemon: daemonSnapshot({
        state: 'failed',
        failure: {
          code: 'START_FAILED',
          detail: null,
          fallbackCommand: 'chatroom machine daemon start --owner-user-id user-1',
        },
      }),
    });

    expect(screen.getByText(SHELL_COPY.daemonGuidance)).toBeInTheDocument();
  });

  it('shows the not-loaded title when the daemon is reachable', () => {
    renderPanel({
      variant: 'machine',
      targetUrl: 'http://127.0.0.1:18765',
      daemon: daemonSnapshot({
        state: 'running_and_current',
        actions: { canStart: false, canRestart: true, canUpdate: false },
      }),
    });

    expect(
      screen.getByRole('heading', { name: 'Daemon local web UI is not loaded' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Daemon local web UI is unreachable' })
    ).not.toBeInTheDocument();
  });
});
