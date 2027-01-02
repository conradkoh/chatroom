// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import {
  DAEMON_STATE_LABELS,
  describeDaemonFailure,
  describePrerequisiteReason,
} from '@workspace/shared/domain/daemon-lifecycle';
import type {
  DaemonFailureCode,
  DaemonState,
  DaemonStatusSnapshot,
  PrerequisiteCheck,
} from '@workspace/shared/domain/daemon-lifecycle';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DaemonStatusSurface } from './DaemonStatusSurface';
import type { DaemonActionKind } from '../../shared/daemon-contract';

const writeText = vi.fn<() => Promise<void>>();

beforeEach(() => {
  writeText.mockReset();
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function snapshot(overrides: Partial<DaemonStatusSnapshot> = {}): DaemonStatusSnapshot {
  return {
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
    ...overrides,
  };
}

function createActions() {
  return {
    refresh: vi.fn(),
    start: vi.fn(),
    restart: vi.fn(),
    update: vi.fn(),
    openUrl: vi.fn(),
    openSettings: vi.fn(),
  };
}

type Actions = ReturnType<typeof createActions>;

function renderSurface(
  snap: DaemonStatusSnapshot,
  options: {
    daemonAction?: DaemonActionKind | null;
    actions?: Actions;
    terminalGuidance?: string;
  } = {}
) {
  const actions = options.actions ?? createActions();
  const view = render(
    <DaemonStatusSurface
      snapshot={snap}
      daemonAction={options.daemonAction ?? null}
      actions={actions}
      terminalGuidance={options.terminalGuidance}
    />
  );
  return { actions, ...view };
}

function accentButtons(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll('button')).filter((button) =>
    button.className.includes('bg-chatroom-accent')
  );
}

function blocker(
  id: PrerequisiteCheck['id'],
  reason: PrerequisiteCheck['reason'],
  action: PrerequisiteCheck['action']
): PrerequisiteCheck {
  return { id, ok: false, reason, action };
}

const NODE_BLOCKER = blocker('node', 'node_missing', {
  kind: 'open_url',
  url: 'https://nodejs.org/en/download',
});
const NPM_BLOCKER = blocker('npm', 'npm_missing', {
  kind: 'open_url',
  url: 'https://nodejs.org/en/download',
});
const CLI_BLOCKER = blocker('chatroom_cli', 'cli_unsupported', {
  kind: 'copy_command',
  command: 'npm install -g chatroom-cli@latest',
});
const SIGN_IN_BLOCKER = blocker('sign_in', 'sign_in_invalid', {
  kind: 'copy_command',
  command: 'chatroom auth login --owner-user-id user-1',
});
const DAEMON_URL_BLOCKER = blocker('daemon', 'daemon_not_local', {
  kind: 'open_settings',
});

describe('state labels and layout', () => {
  it.each(Object.entries(DAEMON_STATE_LABELS) as [DaemonState, string][])(
    'renders the %s label from the shared map',
    (state, label) => {
      const { container } = renderSurface(
        snapshot({ state, actions: { canStart: false, canRestart: false, canUpdate: false } })
      );

      const section = screen.getByRole('region', { name: 'Daemon status' });
      expect(section.tagName).toBe('SECTION');
      expect(section).toHaveAttribute('tabindex', '-1');
      expect(section.className).toContain('w-full rounded-none border border-chatroom-border');
      expect(within(section).getByText(label)).toBeInTheDocument();
      expect(container.querySelector('button.bg-chatroom-accent')).toBeNull();
    }
  );

  it('renders the unknown state with a disabled Checking… button and no actions or fallback', () => {
    renderSurface(snapshot({ state: 'unknown' }));

    const checking = screen.getByRole('button', { name: /Checking…/ });
    expect(checking).toBeDisabled();
    expect(screen.queryByText('Check again')).not.toBeInTheDocument();
    expect(screen.queryByText(/Start in a terminal/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start daemon' })).not.toBeInTheDocument();
  });

  it('shows the three facts and the unknown value in muted text', () => {
    renderSurface(snapshot());

    expect(screen.getByText('Installed CLI')).toBeInTheDocument();
    expect(screen.getByText('1.187.1')).toBeInTheDocument();
    expect(screen.getByText('Daemon version')).toBeInTheDocument();
    expect(screen.getByText('Latest CLI')).toBeInTheDocument();
    const unknown = screen.getByText('unknown');
    expect(unknown.tagName).toBe('DD');
    expect(unknown.className).toContain('text-chatroom-text-muted');
  });

  it('shows the checked URL', () => {
    renderSurface(snapshot());

    expect(screen.getByText('Checked URL')).toBeInTheDocument();
    expect(screen.getByText('http://127.0.0.1:18765')).toBeInTheDocument();
  });

  it('passes the terminal guidance to the fallback block', () => {
    renderSurface(snapshot(), {
      terminalGuidance: 'Run this command in a terminal, then select Retry.',
    });

    expect(
      screen.getByText('Run this command in a terminal, then select Retry.')
    ).toBeInTheDocument();
  });
});

describe('restart notice', () => {
  it('renders no notice when restart.count is 0', () => {
    renderSurface(
      snapshot({
        state: 'running_and_current',
        restart: { count: 0, lastRestartAt: null, consecutive: 0, limit: 5 },
      })
    );

    expect(screen.queryByText(/Restarted automatically/)).not.toBeInTheDocument();
    expect(screen.queryByText(/in a row/)).not.toBeInTheDocument();
  });

  it('renders the singular count and the formatted last restart time', () => {
    renderSurface(
      snapshot({
        state: 'running_and_current',
        restart: {
          count: 1,
          lastRestartAt: Date.UTC(2027, 0, 2, 1, 22, 31),
          consecutive: 0,
          limit: 5,
        },
      })
    );

    expect(
      screen.getByText('Restarted automatically 1 time. Last restart 2027-01-02 01:22:31.')
    ).toBeInTheDocument();
    expect(screen.queryByText(/in a row/)).not.toBeInTheDocument();
  });

  it('renders the plural count and the streak sentence in the warning colour', () => {
    renderSurface(
      snapshot({
        state: 'running_and_update_available',
        restart: {
          count: 2,
          lastRestartAt: Date.UTC(2027, 0, 2, 1, 22, 31),
          consecutive: 2,
          limit: 5,
        },
      })
    );

    expect(
      screen.getByText('Restarted automatically 2 times. Last restart 2027-01-02 01:22:31.')
    ).toBeInTheDocument();
    const streak = screen.getByText(
      '2 crashes in a row. After 5 in a row the daemon stops and shows the cause.'
    );
    expect(streak.className).toContain('text-chatroom-status-warning');
  });

  it('renders the unknown last restart time when the timestamp is null', () => {
    renderSurface(
      snapshot({
        state: 'running_and_current',
        restart: { count: 2, lastRestartAt: null, consecutive: 1, limit: 5 },
      })
    );

    expect(
      screen.getByText('Restarted automatically 2 times. Last restart time unknown.')
    ).toBeInTheDocument();
    expect(
      screen.getByText('1 crash in a row. After 5 in a row the daemon stops and shows the cause.')
    ).toBeInTheDocument();
  });

  it('does not render the notice in non-running states', () => {
    renderSurface(
      snapshot({
        state: 'installed_and_stopped',
        restart: { count: 3, lastRestartAt: null, consecutive: 1, limit: 5 },
      })
    );

    expect(screen.queryByText(/Restarted automatically/)).not.toBeInTheDocument();
  });
});

describe('RESTART_LIMIT_REACHED', () => {
  const limitSnapshot = (detail: string | null, overrides: Partial<DaemonStatusSnapshot> = {}) =>
    snapshot({
      state: 'failed',
      failure: {
        code: 'RESTART_LIMIT_REACHED',
        detail,
        fallbackCommand: 'chatroom machine daemon start --owner-user-id user-1',
      },
      actions: { canStart: true, canRestart: false, canUpdate: false },
      ...overrides,
    });

  it.each([
    ['not_ready', 'The daemon stopped after 5 automatic restarts because it never became ready.'],
    ['exit_code=1', 'The daemon stopped after 5 automatic restarts. The last exit code was 1.'],
    [
      'signal=SIGKILL',
      'The daemon stopped after 5 automatic restarts. The last signal was SIGKILL.',
    ],
    [null, 'The daemon stopped after 5 automatic restarts.'],
  ])('shows the cause sentence for detail %s', (detail, sentence) => {
    renderSurface(limitSnapshot(detail));

    expect(screen.getByText('Daemon needs attention')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(sentence);
    expect(screen.getByRole('alert')).toHaveTextContent(
      describeDaemonFailure('RESTART_LIMIT_REACHED', detail, 5)
    );
  });

  it('renders Start daemon as the accent when canStart is true and confirms it', () => {
    const { container, actions } = renderSurface(limitSnapshot('exit_code=1'));

    const start = screen.getByRole('button', { name: 'Start daemon' });
    expect(accentButtons(container)).toEqual([start]);

    fireEvent.click(start);

    expect(screen.getByText('Start the daemon?')).toBeInTheDocument();
    expect(actions.start).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Start daemon' }));
    expect(actions.start).toHaveBeenCalledTimes(1);
  });

  it('hides Start daemon and accents the first blocker when canStart is false', () => {
    const { container } = renderSurface(
      limitSnapshot('exit_code=1', {
        actions: { canStart: false, canRestart: false, canUpdate: false },
        prerequisites: [NODE_BLOCKER],
      })
    );

    expect(screen.queryByRole('button', { name: 'Start daemon' })).not.toBeInTheDocument();
    const accents = accentButtons(container);
    expect(accents).toHaveLength(1);
    expect(accents[0]).toHaveTextContent('Download Node.js');
  });

  it('hides Start daemon and accents the fallback copy button on Windows', () => {
    const { container } = renderSurface(
      limitSnapshot('exit_code=1', {
        inAppActions: false,
        actions: { canStart: false, canRestart: false, canUpdate: false },
      })
    );

    expect(screen.queryByRole('button', { name: 'Start daemon' })).not.toBeInTheDocument();
    const accents = accentButtons(container);
    expect(accents).toHaveLength(1);
    expect(accents[0]).toHaveTextContent('Copy command');
  });
});

describe('the two kinds of starting', () => {
  it('renders the supervisor note and keeps Check again enabled for derived starting', () => {
    const { actions } = renderSurface(snapshot({ state: 'starting' }));

    expect(screen.getByText('Starting the daemon…')).toBeInTheDocument();
    expect(
      screen.getByText(
        'The chatroom supervisor is starting the daemon and retries it after a crash.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText('Starting…')).not.toBeInTheDocument();
    const checkAgain = screen.getByRole('button', { name: 'Check again' });
    expect(checkAgain).toBeEnabled();
    fireEvent.click(checkAgain);
    expect(actions.refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Start daemon' })).not.toBeInTheDocument();
  });

  it('renders the disabled progress button and disables Check again while starting', () => {
    renderSurface(snapshot({ state: 'starting' }), { daemonAction: 'start' });

    expect(screen.getByRole('button', { name: 'Starting…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Check again' })).toBeDisabled();
    expect(
      screen.queryByText(
        'The chatroom supervisor is starting the daemon and retries it after a crash.'
      )
    ).not.toBeInTheDocument();
  });

  it('renders Updating… for an in-flight update and Restarting… for an in-flight restart', () => {
    renderSurface(snapshot({ state: 'running_and_update_available' }), {
      daemonAction: 'update',
    });
    expect(screen.getByRole('button', { name: 'Updating…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Check again' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Update chatroom CLI' })).not.toBeInTheDocument();

    cleanup();
    renderSurface(snapshot({ state: 'running_and_current' }), { daemonAction: 'restart' });
    expect(screen.getByRole('button', { name: 'Restarting…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Check again' })).toBeDisabled();
  });
});

describe('action gating from snapshot.actions', () => {
  it('renders Start daemon only when canStart is true', () => {
    renderSurface(snapshot());
    expect(screen.getByRole('button', { name: 'Start daemon' })).toBeInTheDocument();

    cleanup();
    renderSurface(snapshot({ actions: { canStart: false, canRestart: false, canUpdate: false } }));
    expect(screen.queryByRole('button', { name: 'Start daemon' })).not.toBeInTheDocument();
  });

  it('renders Restart daemon only when canRestart is true in running_and_current', () => {
    renderSurface(
      snapshot({
        state: 'running_and_current',
        actions: { canStart: false, canRestart: true, canUpdate: false },
      })
    );
    expect(screen.getByRole('button', { name: 'Restart daemon' })).toBeInTheDocument();

    cleanup();
    renderSurface(
      snapshot({
        state: 'running_and_current',
        actions: { canStart: false, canRestart: false, canUpdate: false },
      })
    );
    expect(screen.queryByRole('button', { name: 'Restart daemon' })).not.toBeInTheDocument();
  });

  it('renders Update chatroom CLI and Restart daemon independently', () => {
    renderSurface(
      snapshot({
        state: 'running_and_update_available',
        actions: { canStart: false, canRestart: true, canUpdate: true },
      })
    );
    expect(screen.getByRole('button', { name: 'Update chatroom CLI' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restart daemon' })).toBeInTheDocument();

    cleanup();
    renderSurface(
      snapshot({
        state: 'running_and_update_available',
        actions: { canStart: false, canRestart: false, canUpdate: false },
      })
    );
    expect(screen.queryByRole('button', { name: 'Update chatroom CLI' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restart daemon' })).not.toBeInTheDocument();
  });

  it.each<[DaemonFailureCode, string, 'canStart' | 'canRestart' | 'canUpdate']>([
    ['START_FAILED', 'Retry start', 'canStart'],
    ['RESTART_FAILED', 'Retry restart', 'canRestart'],
    ['UPDATE_INSTALL_FAILED', 'Retry update', 'canUpdate'],
  ])('renders %s retry only when %s is allowed', (code, label, flag) => {
    const failure = {
      code,
      detail: null,
      fallbackCommand: 'chatroom machine daemon start --owner-user-id user-1',
    };
    const allowed = { canStart: false, canRestart: false, canUpdate: false, [flag]: true };
    renderSurface(snapshot({ state: 'failed', failure, actions: allowed }));
    expect(screen.getByRole('button', { name: label })).toBeInTheDocument();

    cleanup();
    renderSurface(
      snapshot({
        state: 'failed',
        failure,
        actions: { canStart: false, canRestart: false, canUpdate: false },
      })
    );
    expect(screen.queryByRole('button', { name: label })).not.toBeInTheDocument();
  });
});

describe('prerequisite rows', () => {
  it('renders each prerequisite reason sentence from the shared function', () => {
    const prerequisites = [
      blocker('node', 'node_old', { kind: 'open_url', url: 'https://nodejs.org/en/download' }),
      blocker('chatroom_cli', 'cli_unsupported', {
        kind: 'copy_command',
        command: 'npm install -g chatroom-cli@latest',
      }),
      blocker('sign_in', 'sign_in_owner_mismatch', {
        kind: 'copy_command',
        command: 'chatroom auth login --owner-user-id user-1',
      }),
      blocker('daemon', 'daemon_not_local', { kind: 'open_settings' }),
    ];
    renderSurface(
      snapshot({
        state: 'failed',
        daemonUrlIssue: 'not_local',
        prerequisites,
        failure: {
          code: 'PREREQUISITE_MISSING',
          detail: 'node',
          fallbackCommand: null,
        },
      })
    );

    expect(
      screen.getByText('Node.js is older than 22.16. Update Node.js, then check again.')
    ).toBeInTheDocument();
    expect(
      screen.getByText('The chatroom CLI is too old for this app. Update it, then check again.')
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'The chatroom CLI is signed in as another user. Sign in as the user signed in to this app.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText('The daemon URL is not on this machine. Use 127.0.0.1, localhost, or [::1].')
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy install command' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy login command' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open settings' })).toBeInTheDocument();
  });

  it('includes the daemon URL in the daemon_stopped and daemon_unexpected_service rows', () => {
    renderSurface(
      snapshot({
        state: 'failed',
        daemonUrlIssue: 'unexpected_service',
        prerequisites: [blocker('daemon', 'daemon_unexpected_service', { kind: 'open_settings' })],
        failure: { code: 'PREREQUISITE_MISSING', detail: 'daemon', fallbackCommand: null },
      })
    );

    expect(
      screen.getByText(
        describePrerequisiteReason('daemon_unexpected_service', 'http://127.0.0.1:18765')
      )
    ).toBeInTheDocument();
    expect(screen.getByText('Open settings')).toBeInTheDocument();
  });

  it('renders row action labels per prerequisite id and action kind', () => {
    renderSurface(
      snapshot({
        state: 'failed',
        prerequisites: [
          NODE_BLOCKER,
          NPM_BLOCKER,
          CLI_BLOCKER,
          SIGN_IN_BLOCKER,
          DAEMON_URL_BLOCKER,
        ],
        daemonUrlIssue: 'not_local',
        failure: { code: 'PREREQUISITE_MISSING', detail: 'node', fallbackCommand: null },
      })
    );

    expect(screen.getAllByRole('button', { name: 'Download Node.js' })).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Copy install command' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy login command' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open settings' })).toBeInTheDocument();
  });

  it('copies the prerequisite command for a copy_command row', async () => {
    writeText.mockResolvedValue(undefined);
    renderSurface(
      snapshot({
        state: 'failed',
        prerequisites: [SIGN_IN_BLOCKER],
        failure: { code: 'PREREQUISITE_MISSING', detail: 'sign_in', fallbackCommand: null },
      })
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy login command' }));
    });

    expect(writeText).toHaveBeenCalledWith('chatroom auth login --owner-user-id user-1');
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('wires the open_url and open_settings row actions', () => {
    const actions = createActions();
    renderSurface(
      snapshot({
        state: 'failed',
        daemonUrlIssue: 'not_local',
        prerequisites: [NODE_BLOCKER, DAEMON_URL_BLOCKER],
        failure: { code: 'PREREQUISITE_MISSING', detail: 'node', fallbackCommand: null },
      }),
      { actions }
    );

    fireEvent.click(screen.getByRole('button', { name: 'Download Node.js' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));

    expect(actions.openUrl).toHaveBeenCalledWith('https://nodejs.org/en/download');
    expect(actions.openSettings).toHaveBeenCalledTimes(1);
  });

  it('renders a row with no action and no button', () => {
    renderSurface(
      snapshot({
        state: 'failed',
        prerequisites: [blocker('node', 'node_missing', null)],
        failure: { code: 'PREREQUISITE_MISSING', detail: 'node', fallbackCommand: null },
      })
    );

    expect(screen.getByText('Node.js 22.16 or later is required.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Download Node.js' })).not.toBeInTheDocument();
  });
});

describe('confirmation', () => {
  it('confirms Start with the self-restart and app-close effect', () => {
    const { actions } = renderSurface(snapshot());

    fireEvent.click(screen.getByRole('button', { name: 'Start daemon' }));

    expect(actions.start).not.toHaveBeenCalled();
    expect(screen.getByText('Start the daemon?')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Starts the daemon from chatroom CLI 1.187.1. Registers this machine for your account. It restarts itself after a crash and keeps running after you close this app.'
      )
    ).toBeInTheDocument();
    const buttons = screen.getAllByRole('button', { name: 'Start daemon' });
    fireEvent.click(buttons[buttons.length - 1]);
    expect(actions.start).toHaveBeenCalledTimes(1);
  });

  it('confirms Restart with the PID when the daemon reports one', () => {
    const { actions } = renderSurface(
      snapshot({
        state: 'running_and_current',
        daemonVersion: '1.187.1',
        daemonPid: 4821,
        actions: { canStart: false, canRestart: true, canUpdate: false },
      })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Restart daemon' }));

    expect(screen.getByText('Restart the daemon?')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Stops the running daemon (PID 4821) and starts it again from chatroom CLI 1.187.1. The daemon local web UI is unavailable for a few seconds. It restarts itself after a crash.'
      )
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Restart daemon' }));
    expect(actions.restart).toHaveBeenCalledTimes(1);
  });

  it('confirms Update with the target version and Update and restart', () => {
    const { actions } = renderSurface(
      snapshot({
        state: 'running_and_update_available',
        actions: { canStart: false, canRestart: false, canUpdate: true },
      })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Update chatroom CLI' }));

    expect(screen.getByText('Update the chatroom CLI?')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Installs chatroom-cli 1.187.2 globally with npm, then restarts the daemon on version 1.187.2.'
      )
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Update and restart' }));
    expect(actions.update).toHaveBeenCalledTimes(1);
  });

  it('closes the confirmation on Cancel and Escape without calling an action', () => {
    const { actions } = renderSurface(snapshot());

    fireEvent.click(screen.getByRole('button', { name: 'Start daemon' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Start the daemon?')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Start daemon' }));
    fireEvent.keyDown(screen.getByRole('button', { name: 'Cancel' }), { key: 'Escape' });
    expect(screen.queryByText('Start the daemon?')).not.toBeInTheDocument();
    expect(actions.start).not.toHaveBeenCalled();
  });

  it('closes the confirmation when the snapshot state changes', () => {
    const { actions, rerender } = renderSurface(snapshot());

    fireEvent.click(screen.getByRole('button', { name: 'Start daemon' }));
    expect(screen.getByText('Start the daemon?')).toBeInTheDocument();

    rerender(
      <DaemonStatusSurface
        snapshot={snapshot({ state: 'starting' })}
        daemonAction={null}
        actions={actions}
      />
    );

    expect(screen.queryByText('Start the daemon?')).not.toBeInTheDocument();
    expect(actions.start).not.toHaveBeenCalled();
  });

  it('closes the confirmation when daemonAction becomes non-null', () => {
    const { actions, rerender } = renderSurface(snapshot());

    fireEvent.click(screen.getByRole('button', { name: 'Start daemon' }));
    rerender(<DaemonStatusSurface snapshot={snapshot()} daemonAction="start" actions={actions} />);

    expect(screen.queryByText('Start the daemon?')).not.toBeInTheDocument();
    expect(actions.start).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Starting…' })).toBeDisabled();
  });

  it('moves focus to the confirm button and back to the primary button on cancel', () => {
    renderSurface(snapshot());

    const start = screen.getByRole('button', { name: 'Start daemon' });
    start.focus();
    fireEvent.click(start);

    const confirm = screen.getByRole('button', { name: 'Start daemon' });
    expect(confirm).not.toBe(start);
    expect(document.activeElement).toBe(confirm);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Start daemon' }));
  });

  it('returns focus to the card when a snapshot change closes the confirmation', async () => {
    const { actions, rerender } = renderSurface(snapshot());

    const start = screen.getByRole('button', { name: 'Start daemon' });
    start.focus();
    fireEvent.click(start);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Start daemon' }));

    await act(async () => {
      rerender(
        <DaemonStatusSurface
          snapshot={snapshot({ state: 'starting' })}
          daemonAction={null}
          actions={actions}
        />
      );
    });

    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Daemon status' }));
  });

  it('moves focus to the card when an action becomes in flight', () => {
    const { actions, rerender } = renderSurface(snapshot());
    const start = screen.getByRole('button', { name: 'Start daemon' });
    start.focus();

    rerender(
      <DaemonStatusSurface
        snapshot={snapshot({ state: 'starting' })}
        daemonAction="start"
        actions={actions}
      />
    );

    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Daemon status' }));
  });

  it('keeps the retry label on the confirm button after a failed action', () => {
    renderSurface(
      snapshot({
        state: 'failed',
        failure: { code: 'START_FAILED', detail: null, fallbackCommand: null },
        actions: { canStart: true, canRestart: false, canUpdate: false },
      })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Retry start' }));

    expect(screen.getByText('Start the daemon?')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry start' })).toBeInTheDocument();
  });
});

describe('failure and fallback', () => {
  it('renders no cause line for PREREQUISITE_MISSING', () => {
    renderSurface(
      snapshot({
        state: 'failed',
        prerequisites: [SIGN_IN_BLOCKER],
        failure: { code: 'PREREQUISITE_MISSING', detail: 'sign_in', fallbackCommand: null },
      })
    );

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(
      screen.getByText('The chatroom CLI sign-in is no longer valid. Sign in again.')
    ).toBeInTheDocument();
  });

  it('renders the cause sentence and Retry start for START_FAILED', () => {
    renderSurface(
      snapshot({
        state: 'failed',
        failure: {
          code: 'START_FAILED',
          detail: 'exit_code=1',
          fallbackCommand: 'chatroom machine daemon start --owner-user-id user-1',
        },
      })
    );

    expect(screen.getByRole('alert')).toHaveTextContent(
      'The daemon stopped before it became ready.'
    );
    expect(screen.getByRole('button', { name: 'Retry start' })).toBeInTheDocument();
    expect(screen.getByText('Start in a terminal')).toBeInTheDocument();
  });

  it('renders no fallback for unknown and running_and_current', () => {
    renderSurface(snapshot({ state: 'unknown' }));
    expect(screen.queryByRole('button', { name: 'Copy command' })).not.toBeInTheDocument();

    cleanup();
    renderSurface(
      snapshot({
        state: 'running_and_current',
        actions: { canStart: false, canRestart: true, canUpdate: false },
      })
    );
    expect(screen.queryByRole('button', { name: 'Copy command' })).not.toBeInTheDocument();
  });

  it('accents the fallback copy button only when the primary action is copy', () => {
    const { container } = renderSurface(snapshot());
    const copy = screen.getByRole('button', { name: 'Copy command' });
    expect(copy.className).not.toContain('bg-chatroom-accent');
    expect(accentButtons(container)).toHaveLength(1);

    cleanup();
    const second = renderSurface(
      snapshot({
        actions: { canStart: false, canRestart: false, canUpdate: false },
        prerequisites: [SIGN_IN_BLOCKER],
        state: 'failed',
        failure: {
          code: 'PREREQUISITE_MISSING',
          detail: 'sign_in',
          fallbackCommand: 'chatroom machine daemon start --owner-user-id user-1',
        },
      })
    );
    const fallbackCopy = screen.getByRole('button', { name: 'Copy command' });
    expect(fallbackCopy.className).toContain('bg-chatroom-accent');
    expect(accentButtons(second.container)).toEqual([fallbackCopy]);
  });

  it('copies the fallback command and shows Copied for 2000 ms', async () => {
    vi.useFakeTimers();
    writeText.mockResolvedValue(undefined);
    renderSurface(snapshot());

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy command' }));
    });

    expect(writeText).toHaveBeenCalledWith('chatroom machine daemon start --owner-user-id user-1');
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1999);
    });
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByRole('button', { name: 'Copy command' })).toBeInTheDocument();
  });

  it('shows a persistent Copy failed. alert after a rejected copy and clears it on the next success', async () => {
    vi.useFakeTimers();
    writeText.mockRejectedValue(new Error('denied'));
    renderSurface(snapshot());

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy command' }));
    });

    expect(screen.getByRole('alert')).toHaveTextContent('Copy failed.');
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Copy failed.');

    writeText.mockResolvedValue(undefined);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy command' }));
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('shows the command string as visible text at most once', () => {
    const { container } = renderSurface(
      snapshot({
        state: 'failed',
        prerequisites: [
          blocker('sign_in', 'sign_in_missing', {
            kind: 'copy_command',
            command: 'chatroom auth login --owner-user-id user-1',
          }),
        ],
        failure: {
          code: 'PREREQUISITE_MISSING',
          detail: 'sign_in',
          fallbackCommand: 'chatroom auth login --owner-user-id user-1',
        },
      })
    );

    const command = 'chatroom auth login --owner-user-id user-1';
    const matches = Array.from(container.querySelectorAll('*')).filter(
      (element) => element.childElementCount === 0 && element.textContent === command
    );
    expect(matches).toHaveLength(1);
  });
});

describe('one accent rule', () => {
  it('renders exactly one accent button for the installed_and_stopped primary action', () => {
    const { container } = renderSurface(snapshot());

    expect(accentButtons(container)).toHaveLength(1);
    expect(accentButtons(container)[0]).toHaveTextContent('Start daemon');
  });

  it('renders zero accent buttons for unknown', () => {
    const { container } = renderSurface(snapshot({ state: 'unknown' }));

    expect(accentButtons(container)).toHaveLength(0);
  });

  it('accents the confirm button while confirming', () => {
    const { container } = renderSurface(snapshot());

    fireEvent.click(screen.getByRole('button', { name: 'Start daemon' }));

    const accents = accentButtons(container);
    expect(accents).toHaveLength(1);
    expect(accents[0]).toHaveTextContent('Start daemon');
  });
});
