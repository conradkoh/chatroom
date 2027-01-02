import type {
  DaemonFailureCode,
  DaemonState,
  DaemonStatusSnapshot,
  PrerequisiteCheck,
} from '@workspace/shared/domain/daemon-lifecycle';
import { describe, expect, it } from 'vitest';

import {
  getDaemonConfirmation,
  getDaemonFallback,
  getDaemonPrimaryAction,
  getDaemonStateTone,
  getPrerequisiteActionLabel,
  isDaemonReachable,
} from './daemon-status';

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

function snap(overrides: Partial<DaemonStatusSnapshot> = {}): DaemonStatusSnapshot {
  return { ...BASE, ...overrides };
}

function blocker(
  id: PrerequisiteCheck['id'],
  reason: PrerequisiteCheck['reason'],
  action: PrerequisiteCheck['action']
): PrerequisiteCheck {
  return { id, ok: false, reason, action };
}

const NODE_URL_BLOCKER = blocker('node', 'node_missing', {
  kind: 'open_url',
  url: 'https://nodejs.org/en/download',
});
const NPM_URL_BLOCKER = blocker('npm', 'npm_missing', {
  kind: 'open_url',
  url: 'https://nodejs.org/en/download',
});
const CLI_COPY_BLOCKER = blocker('chatroom_cli', 'cli_missing', {
  kind: 'copy_command',
  command: 'npm install -g chatroom-cli@latest',
});
const SIGN_IN_COPY_BLOCKER = blocker('sign_in', 'sign_in_missing', {
  kind: 'copy_command',
  command: 'chatroom auth login --owner-user-id user-1',
});
const DAEMON_SETTINGS_BLOCKER = blocker('daemon', 'daemon_not_local', {
  kind: 'open_settings',
});

describe('isDaemonReachable', () => {
  it('is true for running states and a reachable PREREQUISITE_MISSING failure', () => {
    expect(isDaemonReachable(snap({ state: 'running_and_current' }))).toBe(true);
    expect(isDaemonReachable(snap({ state: 'running_and_update_available' }))).toBe(true);
    expect(
      isDaemonReachable(
        snap({
          state: 'failed',
          failure: { code: 'PREREQUISITE_MISSING', detail: 'sign_in', fallbackCommand: null },
        })
      )
    ).toBe(true);
  });

  it('is false for a stopped daemon, unknown, starting, and other failures', () => {
    expect(isDaemonReachable(snap({ state: 'unknown' }))).toBe(false);
    expect(isDaemonReachable(snap({ state: 'installed_and_stopped' }))).toBe(false);
    expect(isDaemonReachable(snap({ state: 'starting' }))).toBe(false);
    expect(isDaemonReachable(snap({ state: 'failed', failure: null }))).toBe(false);
    expect(
      isDaemonReachable(
        snap({
          state: 'failed',
          failure: { code: 'START_FAILED', detail: null, fallbackCommand: null },
        })
      )
    ).toBe(false);
  });
});

describe('getDaemonStateTone', () => {
  it.each<[DaemonState, string]>([
    ['unknown', 'muted'],
    ['not_installed', 'warning'],
    ['installed_and_stopped', 'warning'],
    ['running_and_current', 'success'],
    ['running_and_update_available', 'warning'],
    ['starting', 'info'],
    ['updating', 'info'],
    ['restarting', 'info'],
    ['failed', 'error'],
  ])('%s is %s', (state, tone) => {
    expect(getDaemonStateTone(state)).toBe(tone);
  });
});

describe('getDaemonPrimaryAction', () => {
  it('reports an in-flight action for any state while daemonAction is set', () => {
    for (const state of [
      'unknown',
      'failed',
      'installed_and_stopped',
      'running_and_current',
    ] as const) {
      for (const action of ['start', 'restart', 'update'] as const) {
        expect(getDaemonPrimaryAction(snap({ state }), action)).toEqual({
          kind: 'in_flight',
          action,
        });
      }
    }
  });

  it('returns none for unknown, starting, updating, and restarting with no in-flight action', () => {
    for (const state of ['unknown', 'starting', 'updating', 'restarting'] as const) {
      expect(getDaemonPrimaryAction(snap({ state }), null)).toEqual({ kind: 'none' });
    }
  });

  it('derives the first blocker action for not_installed', () => {
    expect(
      getDaemonPrimaryAction(
        snap({ state: 'not_installed', prerequisites: [NODE_URL_BLOCKER] }),
        null
      )
    ).toEqual({ kind: 'prerequisite', prerequisiteId: 'node' });
    expect(
      getDaemonPrimaryAction(
        snap({ state: 'not_installed', prerequisites: [CLI_COPY_BLOCKER] }),
        null
      )
    ).toEqual({ kind: 'copy' });
    expect(getDaemonPrimaryAction(snap({ state: 'not_installed' }), null)).toEqual({
      kind: 'none',
    });
  });

  it('uses canStart for installed_and_stopped', () => {
    expect(getDaemonPrimaryAction(snap({ state: 'installed_and_stopped' }), null)).toEqual({
      kind: 'in_app',
      action: 'start',
      label: 'Start daemon',
    });
    expect(
      getDaemonPrimaryAction(
        snap({
          state: 'installed_and_stopped',
          actions: { canStart: false, canRestart: false, canUpdate: false },
          prerequisites: [SIGN_IN_COPY_BLOCKER],
        }),
        null
      )
    ).toEqual({ kind: 'copy' });
    expect(
      getDaemonPrimaryAction(
        snap({
          state: 'installed_and_stopped',
          actions: { canStart: false, canRestart: false, canUpdate: false },
          prerequisites: [NODE_URL_BLOCKER],
        }),
        null
      )
    ).toEqual({ kind: 'prerequisite', prerequisiteId: 'node' });
    expect(
      getDaemonPrimaryAction(
        snap({
          state: 'installed_and_stopped',
          actions: { canStart: false, canRestart: false, canUpdate: false },
        }),
        null
      )
    ).toEqual({ kind: 'none' });
  });

  it('is copy for installed_and_stopped on Windows and none for running_and_current on Windows', () => {
    expect(
      getDaemonPrimaryAction(snap({ state: 'installed_and_stopped', inAppActions: false }), null)
    ).toEqual({
      kind: 'copy',
    });
    expect(
      getDaemonPrimaryAction(snap({ state: 'running_and_current', inAppActions: false }), null)
    ).toEqual({
      kind: 'none',
    });
  });

  it('uses canRestart for running_and_current', () => {
    expect(
      getDaemonPrimaryAction(
        snap({
          state: 'running_and_current',
          actions: { canStart: false, canRestart: true, canUpdate: false },
        }),
        null
      )
    ).toEqual({ kind: 'in_app', action: 'restart', label: 'Restart daemon' });
    expect(
      getDaemonPrimaryAction(
        snap({
          state: 'running_and_current',
          actions: { canStart: false, canRestart: false, canUpdate: false },
          prerequisites: [NODE_URL_BLOCKER],
        }),
        null
      )
    ).toEqual({ kind: 'prerequisite', prerequisiteId: 'node' });
    expect(
      getDaemonPrimaryAction(
        snap({
          state: 'running_and_current',
          actions: { canStart: false, canRestart: false, canUpdate: false },
        }),
        null
      )
    ).toEqual({ kind: 'none' });
  });

  it('uses canUpdate for running_and_update_available and keeps canRestart separate', () => {
    expect(
      getDaemonPrimaryAction(
        snap({
          state: 'running_and_update_available',
          actions: { canStart: false, canRestart: true, canUpdate: true },
        }),
        null
      )
    ).toEqual({ kind: 'in_app', action: 'update', label: 'Update chatroom CLI' });
    expect(
      getDaemonPrimaryAction(
        snap({
          state: 'running_and_update_available',
          actions: { canStart: false, canRestart: false, canUpdate: false },
          prerequisites: [NPM_URL_BLOCKER],
        }),
        null
      )
    ).toEqual({ kind: 'prerequisite', prerequisiteId: 'npm' });
    expect(
      getDaemonPrimaryAction(
        snap({
          state: 'running_and_update_available',
          actions: { canStart: false, canRestart: false, canUpdate: false },
          prerequisites: [NODE_URL_BLOCKER, NPM_URL_BLOCKER],
        }),
        null
      )
    ).toEqual({ kind: 'prerequisite', prerequisiteId: 'node' });
    expect(
      getDaemonPrimaryAction(
        snap({
          state: 'running_and_update_available',
          inAppActions: false,
          actions: { canStart: false, canRestart: false, canUpdate: false },
        }),
        null
      )
    ).toEqual({ kind: 'copy' });
  });

  it('returns none for failed with no failure', () => {
    expect(getDaemonPrimaryAction(snap({ state: 'failed', failure: null }), null)).toEqual({
      kind: 'none',
    });
  });

  it('uses the first blocker for PREREQUISITE_MISSING', () => {
    expect(
      getDaemonPrimaryAction(
        snap({
          state: 'failed',
          failure: { code: 'PREREQUISITE_MISSING', detail: 'sign_in', fallbackCommand: null },
          prerequisites: [SIGN_IN_COPY_BLOCKER],
        }),
        null
      )
    ).toEqual({ kind: 'copy' });
    expect(
      getDaemonPrimaryAction(
        snap({
          state: 'failed',
          failure: { code: 'PREREQUISITE_MISSING', detail: 'daemon', fallbackCommand: null },
          daemonUrlIssue: 'not_local',
          prerequisites: [DAEMON_SETTINGS_BLOCKER],
        }),
        null
      )
    ).toEqual({ kind: 'prerequisite', prerequisiteId: 'daemon' });
  });

  it.each<[DaemonFailureCode, string, 'canStart' | 'canRestart' | 'canUpdate']>([
    ['RESTART_LIMIT_REACHED', 'Start daemon', 'canStart'],
    ['START_FAILED', 'Retry start', 'canStart'],
    ['START_TIMEOUT', 'Retry start', 'canStart'],
    ['RESTART_FAILED', 'Retry restart', 'canRestart'],
    ['RESTART_TIMEOUT', 'Retry restart', 'canRestart'],
    ['UPDATE_RESTART_FAILED', 'Retry restart', 'canRestart'],
    ['UPDATE_NPM_NOT_AVAILABLE', 'Retry update', 'canUpdate'],
    ['UPDATE_VERSION_CHECK_FAILED', 'Retry update', 'canUpdate'],
    ['UPDATE_INSTALL_FAILED', 'Retry update', 'canUpdate'],
  ])('%s renders its in-app action when %s is allowed', (code, label, flag) => {
    const actions = { canStart: false, canRestart: false, canUpdate: false, [flag]: true };
    const primary = getDaemonPrimaryAction(
      snap({
        state: 'failed',
        failure: {
          code,
          detail: null,
          fallbackCommand: 'chatroom machine daemon start --owner-user-id user-1',
        },
        actions,
      }),
      null
    );
    expect(primary).toMatchObject({ kind: 'in_app', label });
  });

  it('maps STOP_FAILED to copy only when a fallback command exists', () => {
    expect(
      getDaemonPrimaryAction(
        snap({
          state: 'failed',
          failure: {
            code: 'STOP_FAILED',
            detail: null,
            fallbackCommand: 'chatroom machine daemon start --owner-user-id user-1',
          },
        }),
        null
      )
    ).toEqual({ kind: 'copy' });
    expect(
      getDaemonPrimaryAction(
        snap({
          state: 'failed',
          failure: { code: 'STOP_FAILED', detail: null, fallbackCommand: null },
        }),
        null
      )
    ).toEqual({ kind: 'none' });
  });

  it('falls back to the first blocker when the in-app flag is false', () => {
    expect(
      getDaemonPrimaryAction(
        snap({
          state: 'failed',
          failure: {
            code: 'START_FAILED',
            detail: null,
            fallbackCommand: 'chatroom machine daemon start --owner-user-id user-1',
          },
          actions: { canStart: false, canRestart: false, canUpdate: false },
          prerequisites: [NODE_URL_BLOCKER],
        }),
        null
      )
    ).toEqual({ kind: 'prerequisite', prerequisiteId: 'node' });
    expect(
      getDaemonPrimaryAction(
        snap({
          state: 'failed',
          failure: {
            code: 'UPDATE_INSTALL_FAILED',
            detail: null,
            fallbackCommand: 'npm install -g chatroom-cli@latest',
          },
          actions: { canStart: false, canRestart: false, canUpdate: false },
          prerequisites: [NPM_URL_BLOCKER],
        }),
        null
      )
    ).toEqual({ kind: 'prerequisite', prerequisiteId: 'npm' });
  });

  it('maps a failed action on Windows to copy when a fallback exists', () => {
    expect(
      getDaemonPrimaryAction(
        snap({
          state: 'failed',
          inAppActions: false,
          failure: {
            code: 'RESTART_LIMIT_REACHED',
            detail: 'exit_code=1',
            fallbackCommand: 'chatroom machine daemon start --owner-user-id user-1',
          },
        }),
        null
      )
    ).toEqual({ kind: 'copy' });
    expect(
      getDaemonPrimaryAction(
        snap({
          state: 'failed',
          inAppActions: false,
          failure: { code: 'RESTART_LIMIT_REACHED', detail: 'exit_code=1', fallbackCommand: null },
        }),
        null
      )
    ).toEqual({ kind: 'none' });
  });
});

describe('getDaemonFallback', () => {
  it('returns null for unknown and running_and_current', () => {
    expect(getDaemonFallback(snap({ state: 'unknown' }))).toBeNull();
    expect(getDaemonFallback(snap({ state: 'running_and_current' }))).toBeNull();
  });

  it('labels the not_installed fallback as install', () => {
    expect(getDaemonFallback(snap({ state: 'not_installed' }))).toEqual({
      label: 'Install in a terminal',
      command: 'npm install -g chatroom-cli@latest',
    });
  });

  it('labels an install command as update outside not_installed', () => {
    expect(getDaemonFallback(snap({ state: 'running_and_update_available' }))).toEqual({
      label: 'Update in a terminal',
      command: 'npm install -g chatroom-cli@latest',
    });
  });

  it('uses the failure fallback command for failed', () => {
    expect(
      getDaemonFallback(
        snap({
          state: 'failed',
          failure: {
            code: 'UPDATE_INSTALL_FAILED',
            detail: null,
            fallbackCommand: 'npm install -g chatroom-cli@latest',
          },
        })
      )
    ).toEqual({ label: 'Update in a terminal', command: 'npm install -g chatroom-cli@latest' });
    expect(
      getDaemonFallback(
        snap({
          state: 'failed',
          failure: {
            code: 'RESTART_LIMIT_REACHED',
            detail: 'not_ready',
            fallbackCommand: 'chatroom machine daemon start --owner-user-id user-1',
          },
        })
      )
    ).toEqual({
      label: 'Start in a terminal',
      command: 'chatroom machine daemon start --owner-user-id user-1',
    });
    expect(
      getDaemonFallback(
        snap({
          state: 'failed',
          failure: { code: 'STOP_FAILED', detail: null, fallbackCommand: null },
        })
      )
    ).toBeNull();
  });

  it('labels stopped and in-progress states as start', () => {
    for (const state of ['installed_and_stopped', 'starting', 'restarting'] as const) {
      expect(getDaemonFallback(snap({ state }))).toEqual({
        label: 'Start in a terminal',
        command: 'chatroom machine daemon start --owner-user-id user-1',
      });
    }
  });
});

describe('getDaemonConfirmation', () => {
  it('builds the start confirmation with the CLI version and self-restart wording', () => {
    const confirmation = getDaemonConfirmation(snap({ state: 'installed_and_stopped' }), 'start');
    expect(confirmation.title).toBe('Start the daemon?');
    expect(confirmation.effect).toContain('chatroom CLI 1.187.1');
    expect(confirmation.effect).toContain(
      'It restarts itself after a crash and keeps running after you close this app.'
    );
    expect(confirmation.confirm).toBe('Start daemon');
  });

  it('uses Retry start after a failed start but Start daemon after the restart limit', () => {
    expect(
      getDaemonConfirmation(
        snap({
          state: 'failed',
          failure: { code: 'START_FAILED', detail: null, fallbackCommand: null },
        }),
        'start'
      ).confirm
    ).toBe('Retry start');
    expect(
      getDaemonConfirmation(
        snap({
          state: 'failed',
          failure: { code: 'RESTART_LIMIT_REACHED', detail: 'exit_code=1', fallbackCommand: null },
        }),
        'start'
      ).confirm
    ).toBe('Start daemon');
  });

  it('builds the restart confirmation with the PID and without it when unknown', () => {
    const withPid = getDaemonConfirmation(snap({ daemonPid: 4821 }), 'restart');
    expect(withPid.title).toBe('Restart the daemon?');
    expect(withPid.effect).toContain('Stops the running daemon (PID 4821)');
    expect(withPid.effect).toContain('chatroom CLI 1.187.1');
    expect(withPid.effect).toContain('It restarts itself after a crash.');
    expect(withPid.confirm).toBe('Restart daemon');

    const withoutPid = getDaemonConfirmation(snap({ daemonPid: null }), 'restart');
    expect(withoutPid.effect).toContain('Stops the running daemon and starts it again');
    expect(withoutPid.effect).not.toContain('PID');

    expect(
      getDaemonConfirmation(
        snap({
          state: 'failed',
          failure: { code: 'RESTART_FAILED', detail: null, fallbackCommand: null },
        }),
        'restart'
      ).confirm
    ).toBe('Retry restart');
  });

  it('builds the update confirmation with the target version and the latest fallback', () => {
    const withVersion = getDaemonConfirmation(snap({ latestVersion: '1.187.2' }), 'update');
    expect(withVersion.title).toBe('Update the chatroom CLI?');
    expect(withVersion.effect).toBe(
      'Installs chatroom-cli 1.187.2 globally with npm, then restarts the daemon on version 1.187.2.'
    );
    expect(withVersion.confirm).toBe('Update and restart');

    const withoutVersion = getDaemonConfirmation(snap({ latestVersion: null }), 'update');
    expect(withoutVersion.effect).toBe(
      'Installs the latest chatroom-cli globally with npm, then restarts the daemon on the new version.'
    );

    expect(
      getDaemonConfirmation(
        snap({
          state: 'failed',
          failure: { code: 'UPDATE_INSTALL_FAILED', detail: null, fallbackCommand: null },
        }),
        'update'
      ).confirm
    ).toBe('Retry update');
  });
});

describe('getPrerequisiteActionLabel', () => {
  it('maps each action and prerequisite id to its label', () => {
    expect(getPrerequisiteActionLabel(NODE_URL_BLOCKER)).toBe('Download Node.js');
    expect(getPrerequisiteActionLabel(DAEMON_SETTINGS_BLOCKER)).toBe('Open settings');
    expect(getPrerequisiteActionLabel(CLI_COPY_BLOCKER)).toBe('Copy install command');
    expect(getPrerequisiteActionLabel(SIGN_IN_COPY_BLOCKER)).toBe('Copy login command');
    expect(
      getPrerequisiteActionLabel(
        blocker('daemon', 'daemon_stopped', {
          kind: 'copy_command',
          command: 'chatroom machine daemon start --owner-user-id user-1',
        })
      )
    ).toBe('Copy start command');
    expect(getPrerequisiteActionLabel(blocker('chatroom_cli', 'cli_missing', null))).toBeNull();
  });
});
