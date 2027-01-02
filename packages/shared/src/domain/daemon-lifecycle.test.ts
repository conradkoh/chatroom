import { describe, expect, it } from 'vitest';

import {
  CHATROOM_CLI_INSTALL_COMMAND,
  DAEMON_MAX_CONSECUTIVE_RESTARTS,
  DAEMON_STATE_LABELS,
  DAEMON_STATES,
  NODE_DOWNLOAD_URL,
  actionFailedSnapshot,
  compareVersions,
  createUnknownDaemonSnapshot,
  daemonHttpPort,
  deriveDaemonStatus,
  deriveDaemonUrlIssue,
  describeDaemonFailure,
  describePrerequisiteReason,
  formatDaemonAuthLoginCommand,
  formatDaemonStartCommand,
  formatLastRestart,
  getDaemonFallbackCommand,
  healthUrlFor,
  isHttpDaemonUrl,
  isLocalDaemonHost,
  parseDaemonCommandResult,
  parseLatestVersionResponse,
  parseDaemonStatusSnapshot,
  parseLocalWebHealth,
  parseUserIdMarker,
  parseVersion,
  visiblePrerequisiteRows,
  withActionFailure,
  withProgressState,
} from './daemon-lifecycle.js';
import type {
  DaemonAuthView,
  DaemonHealthView,
  DaemonStatusFacts,
  DaemonStatusSnapshot,
} from './daemon-lifecycle.js';

const runningHealth: DaemonHealthView = {
  reachable: true,
  serviceMatched: true,
  version: '1.187.1',
  pid: 4821,
};

const validAuth: DaemonAuthView = {
  authenticated: true,
  session: 'valid',
  userId: 'user-1',
  machineOwnership: 'owned',
};

function baseFacts(overrides: Partial<DaemonStatusFacts> = {}): DaemonStatusFacts {
  return {
    daemonUrl: 'http://127.0.0.1:18765',
    daemonUrlIssue: null,
    inAppActions: true,
    cliVersion: '1.187.1',
    cliSupported: true,
    nodeVersion: 'v22.16.0',
    npmAvailable: true,
    health: { reachable: false, serviceMatched: false, version: null, pid: null },
    pidFileLive: false,
    supervisor: null,
    auth: validAuth,
    expectedOwnerUserId: null,
    latestVersion: '1.187.1',
    ...overrides,
  };
}

function runningFacts(overrides: Partial<DaemonStatusFacts> = {}): DaemonStatusFacts {
  return baseFacts({ health: runningHealth, ...overrides });
}

describe('DAEMON_STATES and DAEMON_STATE_LABELS', () => {
  it('defines exactly nine states and labels', () => {
    expect([...DAEMON_STATES]).toEqual([
      'unknown',
      'not_installed',
      'installed_and_stopped',
      'running_and_current',
      'running_and_update_available',
      'starting',
      'updating',
      'restarting',
      'failed',
    ]);
    expect(DAEMON_STATE_LABELS).toEqual({
      unknown: 'Checking the daemon…',
      not_installed: 'Chatroom CLI not installed',
      installed_and_stopped: 'Daemon stopped',
      running_and_current: 'Daemon running and current',
      running_and_update_available: 'Daemon update available',
      starting: 'Starting the daemon…',
      updating: 'Updating the chatroom CLI…',
      restarting: 'Restarting the daemon…',
      failed: 'Daemon needs attention',
    });
  });
});

describe('deriveDaemonStatus states', () => {
  it('reports not_installed when the CLI version is null', () => {
    const snapshot = deriveDaemonStatus(baseFacts({ cliVersion: null, cliSupported: false }));
    expect(snapshot.state).toBe('not_installed');
    expect(snapshot.actions).toEqual({ canStart: false, canRestart: false, canUpdate: false });
    const cli = snapshot.prerequisites.find((check) => check.id === 'chatroom_cli');
    expect(cli).toEqual({
      id: 'chatroom_cli',
      ok: false,
      reason: 'cli_missing',
      action: { kind: 'copy_command', command: CHATROOM_CLI_INSTALL_COMMAND },
    });
  });

  it('reports installed_and_stopped when the CLI is present and no daemon answers', () => {
    const snapshot = deriveDaemonStatus(baseFacts());
    expect(snapshot.state).toBe('installed_and_stopped');
    expect(snapshot.actions).toEqual({ canStart: true, canRestart: false, canUpdate: false });
    const daemon = snapshot.prerequisites.find((check) => check.id === 'daemon');
    expect(daemon).toEqual({
      id: 'daemon',
      ok: false,
      reason: 'daemon_stopped',
      action: {
        kind: 'copy_command',
        command: 'chatroom machine daemon start --owner-user-id user-1',
      },
    });
  });

  it('reports running_and_current when every prerequisite and version matches', () => {
    const snapshot = deriveDaemonStatus(runningFacts());
    expect(snapshot.state).toBe('running_and_current');
    expect(snapshot.daemonVersion).toBe('1.187.1');
    expect(snapshot.daemonPid).toBe(4821);
    expect(snapshot.actions).toEqual({ canStart: false, canRestart: true, canUpdate: false });
  });

  it('reports running_and_update_available when the latest version is newer', () => {
    const snapshot = deriveDaemonStatus(runningFacts({ latestVersion: '1.187.2' }));
    expect(snapshot.state).toBe('running_and_update_available');
    expect(snapshot.actions).toEqual({ canStart: false, canRestart: true, canUpdate: true });
  });

  it('reports running_and_update_available when the daemon version differs from the CLI version', () => {
    const snapshot = deriveDaemonStatus(
      runningFacts({ health: { ...runningHealth, version: '1.180.0' } })
    );
    expect(snapshot.state).toBe('running_and_update_available');
  });

  it('reports failed PREREQUISITE_MISSING when a prerequisite is missing on a running daemon', () => {
    const snapshot = deriveDaemonStatus(runningFacts({ npmAvailable: false }));
    expect(snapshot.state).toBe('failed');
    expect(snapshot.failure).toEqual({
      code: 'PREREQUISITE_MISSING',
      detail: 'npm',
      fallbackCommand: null,
    });
    expect(snapshot.actions.canUpdate).toBe(false);
    expect(snapshot.actions.canRestart).toBe(true);
  });

  it('reports starting from a live supervisor in starting or waiting_restart', () => {
    const starting = deriveDaemonStatus(
      baseFacts({
        supervisor: {
          alive: true,
          phase: 'starting',
          restartCount: 2,
          lastRestartAt: 1_700_000_000_000,
          consecutiveCrashes: 2,
          limit: 5,
          failure: null,
        },
      })
    );
    expect(starting.state).toBe('starting');
    expect(starting.actions.canStart).toBe(false);
    expect(starting.restart).toEqual({
      count: 2,
      lastRestartAt: 1_700_000_000_000,
      consecutive: 2,
      limit: 5,
    });

    const waiting = deriveDaemonStatus(
      baseFacts({
        supervisor: {
          alive: true,
          phase: 'waiting_restart',
          restartCount: 1,
          lastRestartAt: null,
          consecutiveCrashes: 1,
          limit: 5,
          failure: null,
        },
      })
    );
    expect(waiting.state).toBe('starting');
  });

  it('reports starting when the PID file is live without a supervisor', () => {
    const snapshot = deriveDaemonStatus(baseFacts({ pidFileLive: true }));
    expect(snapshot.state).toBe('starting');
  });

  it('reports failed RESTART_LIMIT_REACHED from a supervisor failure', () => {
    const snapshot = deriveDaemonStatus(
      baseFacts({
        supervisor: {
          alive: false,
          phase: 'failed',
          restartCount: 5,
          lastRestartAt: 1_700_000_000_000,
          consecutiveCrashes: 6,
          limit: 5,
          failure: { code: 'RESTART_LIMIT_REACHED', detail: 'exit_code=1' },
        },
      })
    );
    expect(snapshot.state).toBe('failed');
    expect(snapshot.failure).toEqual({
      code: 'RESTART_LIMIT_REACHED',
      detail: 'exit_code=1',
      fallbackCommand: 'chatroom machine daemon start --owner-user-id user-1',
    });
    expect(snapshot.restart).toEqual({
      count: 5,
      lastRestartAt: 1_700_000_000_000,
      consecutive: 6,
      limit: 5,
    });
  });

  it('keeps the unknown state from createUnknownDaemonSnapshot', () => {
    const snapshot = createUnknownDaemonSnapshot('http://127.0.0.1:18765', true);
    expect(snapshot.state).toBe('unknown');
    expect(snapshot.actions).toEqual({ canStart: false, canRestart: false, canUpdate: false });
    expect(snapshot.restart.limit).toBe(DAEMON_MAX_CONSECUTIVE_RESTARTS);
  });
});

describe('deriveDaemonStatus prerequisites', () => {
  it('builds node, npm, cli, sign-in and daemon checks in order', () => {
    const snapshot = deriveDaemonStatus(baseFacts({ cliVersion: null, cliSupported: false }));
    expect(snapshot.prerequisites.map((check) => check.id)).toEqual([
      'node',
      'npm',
      'chatroom_cli',
      'sign_in',
      'daemon',
    ]);
  });

  it('marks an old Node.js version with node_old and the download action', () => {
    const snapshot = deriveDaemonStatus(runningFacts({ nodeVersion: 'v20.11.0' }));
    const node = snapshot.prerequisites.find((check) => check.id === 'node');
    expect(node).toEqual({
      id: 'node',
      ok: false,
      reason: 'node_old',
      action: { kind: 'open_url', url: NODE_DOWNLOAD_URL },
    });
  });

  it('reports node_missing and npm_missing with the download action', () => {
    const snapshot = deriveDaemonStatus(runningFacts({ nodeVersion: null, npmAvailable: false }));
    expect(snapshot.prerequisites.find((check) => check.id === 'node')?.reason).toBe(
      'node_missing'
    );
    expect(snapshot.prerequisites.find((check) => check.id === 'npm')?.reason).toBe('npm_missing');
  });

  it('reports cli_unsupported when the CLI is too old', () => {
    const snapshot = deriveDaemonStatus(runningFacts({ cliVersion: '1.0.0', cliSupported: false }));
    expect(snapshot.state).toBe('failed');
    expect(snapshot.prerequisites.find((check) => check.id === 'chatroom_cli')).toEqual({
      id: 'chatroom_cli',
      ok: false,
      reason: 'cli_unsupported',
      action: { kind: 'copy_command', command: CHATROOM_CLI_INSTALL_COMMAND },
    });
    expect(snapshot.failure?.detail).toBe('chatroom_cli');
  });

  it('reports sign-in reasons and a login command action', () => {
    const missing = deriveDaemonStatus(runningFacts({ auth: null }));
    expect(missing.prerequisites.find((check) => check.id === 'sign_in')).toEqual({
      id: 'sign_in',
      ok: false,
      reason: 'sign_in_missing',
      action: { kind: 'copy_command', command: 'chatroom auth login --owner-user-id <userId>' },
    });

    const invalid = deriveDaemonStatus(
      runningFacts({ auth: { ...validAuth, authenticated: false, session: 'invalid' } })
    );
    expect(invalid.prerequisites.find((check) => check.id === 'sign_in')?.reason).toBe(
      'sign_in_invalid'
    );

    const unavailable = deriveDaemonStatus(
      runningFacts({ auth: { ...validAuth, authenticated: false, session: 'unavailable' } })
    );
    expect(unavailable.prerequisites.find((check) => check.id === 'sign_in')?.reason).toBe(
      'sign_in_unavailable'
    );

    const mismatch = deriveDaemonStatus(runningFacts({ expectedOwnerUserId: 'user-2' }));
    const signIn = mismatch.prerequisites.find((check) => check.id === 'sign_in');
    expect(signIn?.reason).toBe('sign_in_owner_mismatch');
    expect(signIn?.action).toEqual({
      kind: 'copy_command',
      command: 'chatroom auth login --owner-user-id user-2',
    });
  });

  it('reports daemon URL issues with the open_settings action', () => {
    const notLocal = deriveDaemonStatus(
      baseFacts({ daemonUrl: 'http://192.168.1.20:18765', daemonUrlIssue: 'not_local' })
    );
    expect(notLocal.prerequisites.find((check) => check.id === 'daemon')).toEqual({
      id: 'daemon',
      ok: false,
      reason: 'daemon_not_local',
      action: { kind: 'open_settings' },
    });

    const notHttp = deriveDaemonStatus(
      baseFacts({ daemonUrl: 'https://127.0.0.1:18765', daemonUrlIssue: 'not_http' })
    );
    expect(notHttp.prerequisites.find((check) => check.id === 'daemon')?.reason).toBe(
      'daemon_not_http'
    );

    const unexpected = deriveDaemonStatus(
      baseFacts({
        health: { reachable: true, serviceMatched: false, version: null, pid: null },
        daemonUrlIssue: 'unexpected_service',
      })
    );
    expect(unexpected.prerequisites.find((check) => check.id === 'daemon')?.reason).toBe(
      'daemon_unexpected_service'
    );
  });

  it('disables in-app actions when inAppActions is false or the URL is invalid', () => {
    const noApp = deriveDaemonStatus(baseFacts({ inAppActions: false }));
    expect(noApp.actions).toEqual({ canStart: false, canRestart: false, canUpdate: false });

    const badUrl = deriveDaemonStatus(
      baseFacts({ daemonUrlIssue: 'not_local', daemonUrl: 'http://192.168.1.20:18765' })
    );
    expect(badUrl.actions).toEqual({ canStart: false, canRestart: false, canUpdate: false });

    const noNpmRunning = deriveDaemonStatus(
      runningFacts({ latestVersion: '1.187.2', npmAvailable: false })
    );
    expect(noNpmRunning.actions).toEqual({ canStart: false, canRestart: true, canUpdate: false });
  });

  it('disables canStart while the supervisor is starting', () => {
    const snapshot = deriveDaemonStatus(
      baseFacts({
        supervisor: {
          alive: true,
          phase: 'starting',
          restartCount: 0,
          lastRestartAt: null,
          consecutiveCrashes: 0,
          limit: 5,
          failure: null,
        },
      })
    );
    expect(snapshot.state).toBe('starting');
    expect(snapshot.actions.canStart).toBe(false);
  });

  it('uses the expected owner id as snapshot ownerUserId', () => {
    const snapshot = deriveDaemonStatus(baseFacts({ expectedOwnerUserId: 'user-9' }));
    expect(snapshot.ownerUserId).toBe('user-9');
  });
});

describe('version helpers', () => {
  it('parses versions with and without a leading v', () => {
    expect(parseVersion('v22.16.0')).toBe('22.16.0');
    expect(parseVersion('1.187.1')).toBe('1.187.1');
    expect(parseVersion('nope')).toBeNull();
  });

  it('compares versions numerically', () => {
    expect(compareVersions('1.187.1', '1.187.2')).toBeLessThan(0);
    expect(compareVersions('1.187.2', '1.187.2')).toBe(0);
    expect(compareVersions('v22.16.0', '22.16.0')).toBe(0);
    expect(compareVersions('v22.17.0', '22.16.0')).toBeGreaterThan(0);
    expect(compareVersions('v20.9.0', '22.16.0')).toBeLessThan(0);
  });
});

describe('URL helpers', () => {
  it('recognises http URLs and local hosts', () => {
    expect(isHttpDaemonUrl('http://127.0.0.1:18765')).toBe(true);
    expect(isHttpDaemonUrl('https://127.0.0.1:18765')).toBe(false);
    expect(isLocalDaemonHost('http://localhost:18765')).toBe(true);
    expect(isLocalDaemonHost('http://[::1]:18765')).toBe(true);
    expect(isLocalDaemonHost('http://192.168.1.20:18765')).toBe(false);
  });

  it('extracts the port and health URL', () => {
    expect(daemonHttpPort('http://127.0.0.1:18765')).toBe(18765);
    expect(daemonHttpPort('http://127.0.0.1')).toBe(80);
    expect(daemonHttpPort('not a url')).toBeNull();
    expect(healthUrlFor('http://127.0.0.1:18765')).toBe('http://127.0.0.1:18765/health');
    expect(healthUrlFor('not a url')).toBeNull();
  });

  it('derives URL issues in not_local, not_http, unexpected_service order', () => {
    const unreachable: DaemonHealthView = {
      reachable: false,
      serviceMatched: false,
      version: null,
      pid: null,
    };
    expect(deriveDaemonUrlIssue('http://192.168.1.20:18765', unreachable)).toBe('not_local');
    expect(deriveDaemonUrlIssue('https://localhost:18765', unreachable)).toBe('not_http');
    expect(
      deriveDaemonUrlIssue('http://127.0.0.1:18765', {
        reachable: true,
        serviceMatched: false,
        version: null,
        pid: null,
      })
    ).toBe('unexpected_service');
    expect(deriveDaemonUrlIssue('http://127.0.0.1:18765', runningHealth)).toBeNull();
  });
});

describe('command formatting', () => {
  it('matches the webapp command shapes', () => {
    expect(formatDaemonStartCommand('user-1')).toBe(
      'chatroom machine daemon start --owner-user-id user-1'
    );
    expect(formatDaemonStartCommand(null)).toBe(
      'chatroom machine daemon start --owner-user-id <userId>'
    );
    expect(formatDaemonAuthLoginCommand('user-1')).toBe(
      'chatroom auth login --owner-user-id user-1'
    );
    expect(formatDaemonAuthLoginCommand(null)).toBe('chatroom auth login --owner-user-id <userId>');
    expect(formatDaemonAuthLoginCommand('user-1', true)).toBe(
      'chatroom auth login --owner-user-id user-1 --force'
    );
  });
});

describe('progress and failure snapshots', () => {
  it('withProgressState clears failure and actions', () => {
    const base = deriveDaemonStatus(runningFacts({ latestVersion: '1.187.2' }));
    for (const state of ['starting', 'updating', 'restarting'] as const) {
      const result = withProgressState(base, state);
      expect(result.state).toBe(state);
      expect(result.failure).toBeNull();
      expect(result.actions).toEqual({ canStart: false, canRestart: false, canUpdate: false });
    }
  });

  it('withActionFailure keeps the base actions and sets failed', () => {
    const base = deriveDaemonStatus(runningFacts({ latestVersion: '1.187.2' }));
    const result = withActionFailure(base, {
      code: 'UPDATE_NPM_NOT_AVAILABLE',
      detail: 'npm is not available',
      fallbackCommand: CHATROOM_CLI_INSTALL_COMMAND,
    });
    expect(result.state).toBe('failed');
    expect(result.failure?.code).toBe('UPDATE_NPM_NOT_AVAILABLE');
    expect(result.actions).toEqual(base.actions);
  });

  it('actionFailedSnapshot maps each action to its code and fallback', () => {
    const base = deriveDaemonStatus(runningFacts());
    expect(actionFailedSnapshot('start', base, 'boom')).toEqual({
      ...base,
      state: 'failed',
      failure: {
        code: 'START_FAILED',
        detail: 'boom',
        fallbackCommand: 'chatroom machine daemon start --owner-user-id user-1',
      },
    });
    expect(actionFailedSnapshot('restart', base, null).failure).toEqual({
      code: 'RESTART_FAILED',
      detail: null,
      fallbackCommand: 'chatroom machine daemon start --owner-user-id user-1',
    });
    expect(actionFailedSnapshot('update', base, null).failure).toEqual({
      code: 'UPDATE_INSTALL_FAILED',
      detail: null,
      fallbackCommand: CHATROOM_CLI_INSTALL_COMMAND,
    });
  });
});

describe('shared wording', () => {
  it('describes every prerequisite reason', () => {
    const url = 'http://127.0.0.1:18765';
    expect(describePrerequisiteReason('node_missing', url)).toBe(
      'Node.js 22.16 or later is required.'
    );
    expect(describePrerequisiteReason('node_old', url)).toBe(
      'Node.js is older than 22.16. Update Node.js, then check again.'
    );
    expect(describePrerequisiteReason('npm_missing', url)).toBe(
      'npm is not available. Install Node.js with npm, then check again.'
    );
    expect(describePrerequisiteReason('cli_missing', url)).toBe(
      'The chatroom CLI is not installed.'
    );
    expect(describePrerequisiteReason('cli_unsupported', url)).toBe(
      'The chatroom CLI is too old for this app. Update it, then check again.'
    );
    expect(describePrerequisiteReason('sign_in_missing', url)).toBe(
      'The chatroom CLI is not signed in.'
    );
    expect(describePrerequisiteReason('sign_in_invalid', url)).toBe(
      'The chatroom CLI sign-in is no longer valid. Sign in again.'
    );
    expect(describePrerequisiteReason('sign_in_unavailable', url)).toBe(
      'Could not check the chatroom CLI sign-in. Check again.'
    );
    expect(describePrerequisiteReason('sign_in_owner_mismatch', url)).toBe(
      'The chatroom CLI is signed in as another user. Sign in as the user signed in to this app.'
    );
    expect(describePrerequisiteReason('daemon_stopped', url)).toBe(
      'No daemon answers at http://127.0.0.1:18765.'
    );
    expect(describePrerequisiteReason('daemon_not_local', url)).toBe(
      'The daemon URL is not on this machine. Use 127.0.0.1, localhost, or [::1].'
    );
    expect(describePrerequisiteReason('daemon_not_http', url)).toBe(
      'The daemon URL must use http.'
    );
    expect(describePrerequisiteReason('daemon_unexpected_service', url)).toBe(
      'Another service answers at http://127.0.0.1:18765.'
    );
  });

  it('describes every failure code', () => {
    expect(describeDaemonFailure('PREREQUISITE_MISSING', 'npm', 5)).toBe(
      'A required prerequisite is missing.'
    );
    expect(describeDaemonFailure('RESTART_LIMIT_REACHED', 'not_ready', 5)).toBe(
      'The daemon stopped after 5 automatic restarts because it never became ready.'
    );
    expect(describeDaemonFailure('RESTART_LIMIT_REACHED', 'exit_code=1', 5)).toBe(
      'The daemon stopped after 5 automatic restarts. The last exit code was 1.'
    );
    expect(describeDaemonFailure('RESTART_LIMIT_REACHED', 'signal=SIGKILL', 5)).toBe(
      'The daemon stopped after 5 automatic restarts. The last signal was SIGKILL.'
    );
    expect(describeDaemonFailure('RESTART_LIMIT_REACHED', null, 5)).toBe(
      'The daemon stopped after 5 automatic restarts.'
    );
    expect(describeDaemonFailure('START_FAILED', null, 5)).toBe(
      'The daemon stopped before it became ready.'
    );
    expect(describeDaemonFailure('START_TIMEOUT', null, 5)).toBe(
      'The daemon did not become ready in time.'
    );
    expect(describeDaemonFailure('RESTART_FAILED', null, 5)).toBe(
      'The daemon stopped before it restarted.'
    );
    expect(describeDaemonFailure('RESTART_TIMEOUT', null, 5)).toBe(
      'The daemon did not restart in time.'
    );
    expect(describeDaemonFailure('UPDATE_NPM_NOT_AVAILABLE', null, 5)).toBe(
      'npm is not available. Install Node.js, then try again.'
    );
    expect(describeDaemonFailure('UPDATE_VERSION_CHECK_FAILED', null, 5)).toBe(
      'Could not check the latest chatroom CLI version.'
    );
    expect(describeDaemonFailure('UPDATE_INSTALL_FAILED', null, 5)).toBe(
      'Could not update the chatroom CLI.'
    );
    expect(describeDaemonFailure('UPDATE_RESTART_FAILED', null, 5)).toBe(
      'The chatroom CLI updated, but the daemon did not restart.'
    );
    expect(describeDaemonFailure('STOP_FAILED', null, 5)).toBe('Could not stop the daemon.');
  });

  it('visiblePrerequisiteRows skips ok rows and hides the daemon row without a URL issue', () => {
    const stopped = deriveDaemonStatus(baseFacts());
    expect(visiblePrerequisiteRows(stopped)).toEqual([]);

    const stoppedWithIssue = deriveDaemonStatus(
      baseFacts({ daemonUrlIssue: 'not_local', daemonUrl: 'http://192.168.1.20:18765' })
    );
    expect(visiblePrerequisiteRows(stoppedWithIssue).map((check) => check.id)).toEqual(['daemon']);

    const missing = deriveDaemonStatus(
      runningFacts({ npmAvailable: false, nodeVersion: 'v20.0.0' })
    );
    expect(visiblePrerequisiteRows(missing).map((check) => check.id)).toEqual(['node', 'npm']);
  });

  it('getDaemonFallbackCommand returns the fallback per state', () => {
    const stopped = deriveDaemonStatus(baseFacts());
    expect(getDaemonFallbackCommand(stopped)).toBe(
      'chatroom machine daemon start --owner-user-id user-1'
    );

    const running = deriveDaemonStatus(runningFacts());
    expect(getDaemonFallbackCommand(running)).toBeNull();

    expect(
      getDaemonFallbackCommand(createUnknownDaemonSnapshot('http://127.0.0.1:18765', true))
    ).toBeNull();

    const notInstalled = deriveDaemonStatus(baseFacts({ cliVersion: null, cliSupported: false }));
    expect(getDaemonFallbackCommand(notInstalled)).toBe(CHATROOM_CLI_INSTALL_COMMAND);

    const updateAvailable = deriveDaemonStatus(runningFacts({ latestVersion: '1.187.2' }));
    expect(getDaemonFallbackCommand(updateAvailable)).toBe(CHATROOM_CLI_INSTALL_COMMAND);

    const updating = withProgressState(updateAvailable, 'updating');
    expect(getDaemonFallbackCommand(updating)).toBe(CHATROOM_CLI_INSTALL_COMMAND);

    const starting = deriveDaemonStatus(baseFacts({ pidFileLive: true }));
    expect(getDaemonFallbackCommand(starting)).toBe(
      'chatroom machine daemon start --owner-user-id user-1'
    );

    const restarting = withProgressState(running, 'restarting');
    expect(getDaemonFallbackCommand(restarting)).toBe(
      'chatroom machine daemon start --owner-user-id user-1'
    );

    const failedWithFallback = withActionFailure(running, {
      code: 'UPDATE_INSTALL_FAILED',
      detail: null,
      fallbackCommand: CHATROOM_CLI_INSTALL_COMMAND,
    });
    expect(getDaemonFallbackCommand(failedWithFallback)).toBe(CHATROOM_CLI_INSTALL_COMMAND);

    const failedWithoutFallback = withActionFailure(running, {
      code: 'STOP_FAILED',
      detail: null,
      fallbackCommand: null,
    });
    expect(getDaemonFallbackCommand(failedWithoutFallback)).toBeNull();
  });

  it('formats the last restart time or never', () => {
    expect(formatLastRestart(null)).toBe('never');
    expect(formatLastRestart(1_700_000_000_000)).toBe('2023-11-14 22:13:20');
  });
});

describe('guards', () => {
  it('parses a local web health body with optional version and pid', () => {
    expect(parseLocalWebHealth({ status: 'ok', service: 'v2-local-web' })).toEqual({
      status: 'ok',
      service: 'v2-local-web',
    });
    expect(
      parseLocalWebHealth({ status: 'ok', service: 'v2-local-web', version: '1.187.1', pid: 42 })
    ).toEqual({ status: 'ok', service: 'v2-local-web', version: '1.187.1', pid: 42 });
    expect(parseLocalWebHealth({ status: 'nope', service: 'v2-local-web' })).toBeNull();
    expect(parseLocalWebHealth({ status: 'ok', service: 'v2-local-web', pid: '42' })).toBeNull();
  });

  it('parses a latest-version response body', () => {
    expect(parseLatestVersionResponse({ version: '1.187.1' })).toBe('1.187.1');
    expect(parseLatestVersionResponse({ version: 'v1.187.1' })).toBe('1.187.1');
    expect(parseLatestVersionResponse({ version: '' })).toBeNull();
    expect(parseLatestVersionResponse({})).toBeNull();
    expect(parseLatestVersionResponse(null)).toBeNull();
    expect(parseLatestVersionResponse(['1.187.1'])).toBeNull();
  });

  it('round-trips a snapshot through parseDaemonStatusSnapshot', () => {
    const snapshot = deriveDaemonStatus(
      runningFacts({ latestVersion: '1.187.2', expectedOwnerUserId: 'user-1' })
    );
    expect(parseDaemonStatusSnapshot(snapshot)).toEqual(snapshot);
    expect(parseDaemonStatusSnapshot(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot);
    expect(parseDaemonStatusSnapshot({ ...snapshot, state: 'bogus' })).toBeNull();
    expect(parseDaemonStatusSnapshot({ ...snapshot, daemonUrlIssue: 'bogus' })).toBeNull();
    expect(parseDaemonStatusSnapshot({ ...snapshot, prerequisites: [{ id: 'x' }] })).toBeNull();
    expect(
      parseDaemonStatusSnapshot({
        ...snapshot,
        prerequisites: [{ id: 'node', ok: true, reason: 'bogus', action: null }],
      })
    ).toBeNull();
    expect(
      parseDaemonStatusSnapshot({
        ...snapshot,
        failure: { code: 'NOT_A_CODE', detail: null, fallbackCommand: null },
      })
    ).toBeNull();
    expect(parseDaemonStatusSnapshot({ ...snapshot, actions: { canStart: true } })).toBeNull();
  });

  it('round-trips a command result', () => {
    const snapshot: DaemonStatusSnapshot = deriveDaemonStatus(baseFacts());
    expect(parseDaemonCommandResult({ ok: true, snapshot })).toEqual({ ok: true, snapshot });
    expect(parseDaemonCommandResult({ ok: 'yes', snapshot })).toBeNull();
    expect(parseDaemonCommandResult({ ok: true })).toBeNull();
  });

  it('parses a user id marker', () => {
    expect(parseUserIdMarker('user-1')).toBe('user-1');
    expect(parseUserIdMarker('')).toBeNull();
    expect(parseUserIdMarker(null)).toBeNull();
    expect(parseUserIdMarker(42)).toBeNull();
  });
});
