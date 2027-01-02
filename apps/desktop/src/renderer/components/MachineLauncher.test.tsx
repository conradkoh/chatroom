// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  createUnknownDaemonSnapshot,
  type DaemonStatusSnapshot,
} from '@workspace/shared/domain/daemon-lifecycle';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MachineLauncher } from './MachineLauncher';
import type { DaemonActionKind, DaemonSurfaceActions } from '../../shared/daemon-contract';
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

function renderLauncher(
  overrides: {
    daemon?: DaemonStatusSnapshot;
    daemonAction?: DaemonActionKind | null;
    daemonActions?: DaemonSurfaceActions;
    onOpenDaemonUi?: () => void;
  } = {}
) {
  const daemonActions = overrides.daemonActions ?? createActions();
  const onOpenDaemonUi = overrides.onOpenDaemonUi ?? vi.fn();
  render(
    <MachineLauncher
      daemon={overrides.daemon ?? daemonSnapshot()}
      daemonAction={overrides.daemonAction ?? null}
      daemonActions={daemonActions}
      onOpenDaemonUi={onOpenDaemonUi}
    />
  );
  return { daemonActions, onOpenDaemonUi };
}

function daemonEntry(): HTMLElement {
  return screen.getByRole('button', { name: /Daemon local web UI/ });
}

describe('MachineLauncher', () => {
  it('renders the Machine heading, the daemon status card and one daemon local web UI entry', () => {
    renderLauncher();

    expect(screen.getByRole('heading', { name: 'Machine' })).toBeInTheDocument();
    expect(screen.getByText(SHELL_COPY.launcherDescription)).toBeInTheDocument();
    const card = screen.getByRole('region', { name: 'Daemon status' });
    expect(card).toHaveTextContent('Daemon stopped');
    const entries = screen.getAllByRole('button', { name: /Daemon local web UI/ });
    expect(entries).toHaveLength(1);
    const entry = entries[0] as HTMLElement;
    expect(entry).toHaveTextContent(SHELL_COPY.daemonEntryTitle);
    expect(entry).toHaveTextContent('http://127.0.0.1:18765');
    expect(entry).toHaveTextContent(SHELL_COPY.daemonEntryDescription);
  });

  it('renders the daemon status card above the daemon local web UI entry', () => {
    renderLauncher();

    const card = screen.getByRole('region', { name: 'Daemon status' });
    const entry = daemonEntry();
    expect(card.compareDocumentPosition(entry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('sizes the entry as a full-width bounded card', () => {
    renderLauncher();

    const entry = daemonEntry();
    expect(entry.className).toContain('min-h-[88px]');
    expect(entry.className).toContain('w-full');
    expect(entry.className).toContain('border-2');
    expect(entry.className).toContain('p-4');
    expect(entry.className).toContain('mt-4');
  });

  it('calls onOpenDaemonUi once when the entry is activated', () => {
    const { onOpenDaemonUi } = renderLauncher();

    fireEvent.click(daemonEntry());

    expect(onOpenDaemonUi).toHaveBeenCalledTimes(1);
  });

  it('renders a native type=button entry so Enter and Space activate it', () => {
    renderLauncher();

    const entry = daemonEntry();
    expect(entry.tagName).toBe('BUTTON');
    expect(entry).toHaveAttribute('type', 'button');
  });

  it('passes daemonAction through to the card', () => {
    renderLauncher({ daemonAction: 'start' });

    expect(screen.getByRole('button', { name: 'Starting…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Check again' })).toBeDisabled();
  });

  it('wires the card action callbacks to the daemon actions', () => {
    const daemonActions = createActions();
    renderLauncher({ daemonActions });

    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(daemonActions.refresh).toHaveBeenCalledTimes(1);
  });
});
