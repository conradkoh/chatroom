import {
  CHATROOM_CLI_INSTALL_COMMAND,
  DAEMON_STATE_LABELS,
  parseDaemonStatusSnapshot,
} from '@workspace/shared/domain/daemon-lifecycle';
import type {
  DaemonAuthView,
  DaemonHealthView,
  DaemonStatusSnapshot,
} from '@workspace/shared/domain/daemon-lifecycle';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { daemonStatus, formatDaemonStatusText } from './daemon-status.js';
import type { DaemonStatusDeps, DaemonStatusOptions } from './daemon-status.js';
import type { DaemonSupervisorState } from '../../infrastructure/machine/daemon-supervisor-state.js';

const DAEMON_URL = 'http://127.0.0.1:18765';
const RUNNING_HEALTH: DaemonHealthView = {
  reachable: true,
  serviceMatched: true,
  version: '1.187.1',
  pid: 4821,
};
const UNREACHABLE_HEALTH: DaemonHealthView = {
  reachable: false,
  serviceMatched: false,
  version: null,
  pid: null,
};
const VALID_AUTH: DaemonAuthView = {
  authenticated: true,
  session: 'valid',
  userId: 'user-1',
  machineOwnership: 'owned',
};

function supervisorState(overrides: Partial<DaemonSupervisorState> = {}): DaemonSupervisorState {
  return {
    version: 1,
    runId: 'run-1',
    supervisorPid: 4_000,
    supervisorStartMarker: 'marker',
    workerPid: null,
    phase: 'running',
    restartCount: 0,
    lastRestartAt: null,
    consecutiveCrashes: 0,
    maxConsecutiveRestarts: 5,
    lastFailure: null,
    failure: null,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function createDeps(overrides: Partial<DaemonStatusDeps> = {}): DaemonStatusDeps {
  return {
    probeHealth: vi.fn(async () => UNREACHABLE_HEALTH),
    readSupervisor: vi.fn(async () => ({ state: null, alive: false })),
    peekPid: vi.fn(() => ({ running: false, pid: null })),
    readAuth: vi.fn(async () => VALID_AUTH),
    checkNpm: vi.fn(async () => true),
    readLatestVersion: vi.fn(async () => '1.187.1'),
    getCliVersion: vi.fn(() => '1.187.1'),
    getNodeVersion: vi.fn(() => 'v22.16.0'),
    platform: 'darwin' as NodeJS.Platform,
    now: () => 1_700_000_000_000,
    ...overrides,
  };
}

let logSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function printedText(): string {
  return logSpy.mock.calls.map((call: unknown[]) => String(call[0])).join('\n');
}

async function run(
  options: DaemonStatusOptions = {},
  deps: DaemonStatusDeps = createDeps()
): Promise<DaemonStatusSnapshot> {
  const result = await daemonStatus({ daemonUrl: DAEMON_URL, ...options }, deps);
  expect(result.exitCode).toBe(0);
  return result.snapshot;
}

describe('daemonStatus states', () => {
  it('reports installed_and_stopped with the exact text lines', async () => {
    const snapshot = await run();

    expect(snapshot.state).toBe('installed_and_stopped');
    expect(snapshot.actions).toEqual({ canStart: true, canRestart: false, canUpdate: false });
    expect(printedText()).toBe(
      [
        'Status: Daemon stopped',
        'Checked URL: http://127.0.0.1:18765',
        'Installed CLI: 1.187.1',
        'Daemon version: unknown',
        'Automatic restarts: 0',
        'Last restart: never',
        'Run: chatroom machine daemon start --owner-user-id user-1',
      ].join('\n')
    );
  });

  it('reports not_installed when the CLI version is null', async () => {
    const snapshot = await run(
      {},
      createDeps({ getCliVersion: vi.fn(() => null as unknown as string) })
    );

    expect(snapshot.state).toBe('not_installed');
    expect(printedText()).toContain(`Status: ${DAEMON_STATE_LABELS.not_installed}`);
    expect(printedText()).toContain(`Run: ${CHATROOM_CLI_INSTALL_COMMAND}`);
  });

  it('reports running_and_current', async () => {
    const snapshot = await run({}, createDeps({ probeHealth: vi.fn(async () => RUNNING_HEALTH) }));

    expect(snapshot.state).toBe('running_and_current');
    expect(snapshot.daemonVersion).toBe('1.187.1');
    expect(snapshot.daemonPid).toBe(4821);
    expect(snapshot.actions).toEqual({ canStart: false, canRestart: true, canUpdate: false });
    expect(printedText()).toBe(
      [
        'Status: Daemon running and current',
        'Checked URL: http://127.0.0.1:18765',
        'Installed CLI: 1.187.1',
        'Daemon version: 1.187.1',
        'Automatic restarts: 0',
        'Last restart: never',
      ].join('\n')
    );
  });

  it('reports running_and_update_available when a newer CLI exists', async () => {
    const snapshot = await run(
      {},
      createDeps({
        probeHealth: vi.fn(async () => RUNNING_HEALTH),
        readLatestVersion: vi.fn(async () => '1.187.2'),
      })
    );

    expect(snapshot.state).toBe('running_and_update_available');
    expect(snapshot.latestVersion).toBe('1.187.2');
    expect(snapshot.actions).toEqual({ canStart: false, canRestart: true, canUpdate: true });
    expect(printedText()).toContain(`Status: ${DAEMON_STATE_LABELS.running_and_update_available}`);
    expect(printedText()).toContain(`Run: ${CHATROOM_CLI_INSTALL_COMMAND}`);
  });

  it('reports running_and_update_available on a daemon version mismatch', async () => {
    const snapshot = await run(
      {},
      createDeps({
        probeHealth: vi.fn(async () => ({ ...RUNNING_HEALTH, version: '1.180.0' })),
      })
    );

    expect(snapshot.state).toBe('running_and_update_available');
  });

  it('reports starting from a live supervisor and prints restart history', async () => {
    const snapshot = await run(
      {},
      createDeps({
        readSupervisor: vi.fn(async () => ({
          state: supervisorState({
            phase: 'waiting_restart',
            restartCount: 2,
            lastRestartAt: 1_700_000_000_000,
          }),
          alive: true,
        })),
      })
    );

    expect(snapshot.state).toBe('starting');
    expect(snapshot.restart).toEqual({
      count: 2,
      lastRestartAt: 1_700_000_000_000,
      consecutive: 0,
      limit: 5,
    });
    expect(printedText()).toBe(
      [
        'Status: Starting the daemon…',
        'Checked URL: http://127.0.0.1:18765',
        'Installed CLI: 1.187.1',
        'Daemon version: unknown',
        'Automatic restarts: 2',
        'Last restart: 2023-11-14 22:13:20',
        'Run: chatroom machine daemon start --owner-user-id user-1',
      ].join('\n')
    );
  });

  it('reports starting when the PID file is live', async () => {
    const snapshot = await run(
      {},
      createDeps({ peekPid: vi.fn(() => ({ running: true, pid: 700 })) })
    );

    expect(snapshot.state).toBe('starting');
  });

  it('reports failed PREREQUISITE_MISSING without a Cause line', async () => {
    const snapshot = await run(
      {},
      createDeps({
        probeHealth: vi.fn(async () => RUNNING_HEALTH),
        checkNpm: vi.fn(async () => false),
      })
    );

    expect(snapshot.state).toBe('failed');
    expect(snapshot.failure).toEqual({
      code: 'PREREQUISITE_MISSING',
      detail: 'npm',
      fallbackCommand: null,
    });
    const text = printedText();
    expect(text).toContain(`Status: ${DAEMON_STATE_LABELS.failed}`);
    expect(text).toContain(
      'Prerequisite: npm (npm_missing) — npm is not available. Install Node.js with npm, then check again.'
    );
    expect(text).not.toContain('Cause:');
  });

  it('reports failed PREREQUISITE_MISSING with a copyable sign-in fallback', async () => {
    const snapshot = await run(
      {},
      createDeps({
        probeHealth: vi.fn(async () => RUNNING_HEALTH),
        readAuth: vi.fn(async () => ({
          authenticated: false,
          session: 'invalid' as const,
          userId: null,
          machineOwnership: null,
        })),
      })
    );

    expect(snapshot.state).toBe('failed');
    expect(snapshot.failure?.detail).toBe('sign_in');
    const text = printedText();
    expect(text).toContain(
      'Prerequisite: sign_in (sign_in_invalid) — The chatroom CLI sign-in is no longer valid. Sign in again.'
    );
    expect(text).toContain('Run: chatroom auth login --owner-user-id <userId>');
  });

  it('reports failed RESTART_LIMIT_REACHED with the detail and cause sentence', async () => {
    const snapshot = await run(
      {},
      createDeps({
        readSupervisor: vi.fn(async () => ({
          state: supervisorState({
            phase: 'failed',
            restartCount: 5,
            lastRestartAt: 1_700_000_000_000,
            consecutiveCrashes: 6,
            failure: { code: 'RESTART_LIMIT_REACHED', detail: 'exit_code=1' },
          }),
          alive: false,
        })),
      })
    );

    expect(snapshot.state).toBe('failed');
    expect(snapshot.failure).toEqual({
      code: 'RESTART_LIMIT_REACHED',
      detail: 'exit_code=1',
      fallbackCommand: 'chatroom machine daemon start --owner-user-id user-1',
    });
    expect(printedText()).toBe(
      [
        'Status: Daemon needs attention',
        'Checked URL: http://127.0.0.1:18765',
        'Installed CLI: 1.187.1',
        'Daemon version: unknown',
        'Automatic restarts: 5',
        'Last restart: 2023-11-14 22:13:20',
        'Cause: RESTART_LIMIT_REACHED (exit_code=1) — The daemon stopped after 5 automatic restarts. The last exit code was 1.',
        'Run: chatroom machine daemon start --owner-user-id user-1',
      ].join('\n')
    );
  });

  it('prints a RESTART_LIMIT_REACHED cause without detail when the detail is null', async () => {
    const snapshot = await run(
      {},
      createDeps({
        readSupervisor: vi.fn(async () => ({
          state: supervisorState({ phase: 'failed', failure: null }),
          alive: false,
        })),
      })
    );

    expect(snapshot.failure?.detail).toBeNull();
    expect(printedText()).toContain('Cause: RESTART_LIMIT_REACHED — ');
  });

  it('skips the health probe and reports a URL issue for a non-local URL', async () => {
    const probeHealth = vi.fn(async () => RUNNING_HEALTH);
    const snapshot = await run(
      { daemonUrl: 'http://192.168.1.20:18765' },
      createDeps({ probeHealth })
    );

    expect(probeHealth).not.toHaveBeenCalled();
    expect(snapshot.daemonUrlIssue).toBe('not_local');
    expect(snapshot.actions).toEqual({ canStart: false, canRestart: false, canUpdate: false });
    expect(printedText()).toContain(
      'Prerequisite: daemon (daemon_not_local) — The daemon URL is not on this machine. Use 127.0.0.1, localhost, or [::1].'
    );
  });

  it('uses the --owner-user-id option for ownership checks and commands', async () => {
    const snapshot = await run(
      { ownerUserId: 'user-1' },
      createDeps({ probeHealth: vi.fn(async () => RUNNING_HEALTH) })
    );

    expect(snapshot.ownerUserId).toBe('user-1');
    expect(snapshot.state).toBe('running_and_current');
  });
});

describe('daemonStatus output and validation', () => {
  it('prints one JSON snapshot line in json mode', async () => {
    const deps = createDeps({ probeHealth: vi.fn(async () => RUNNING_HEALTH) });
    const snapshot = await run({ format: 'json' }, deps);

    expect(logSpy).toHaveBeenCalledOnce();
    const line = String(logSpy.mock.calls[0]?.[0]);
    expect(line).not.toContain('\n');
    expect(parseDaemonStatusSnapshot(JSON.parse(line))).toEqual(snapshot);
  });

  it('carries the restart history in the JSON snapshot', async () => {
    const snapshot = await run(
      { format: 'json' },
      createDeps({
        readSupervisor: vi.fn(async () => ({
          state: supervisorState({
            phase: 'running',
            restartCount: 3,
            lastRestartAt: 1_700_000_000_000,
            consecutiveCrashes: 1,
          }),
          alive: true,
        })),
        probeHealth: vi.fn(async () => RUNNING_HEALTH),
      })
    );

    expect(snapshot.restart).toEqual({
      count: 3,
      lastRestartAt: 1_700_000_000_000,
      consecutive: 1,
      limit: 5,
    });
  });

  it('labels every printed state with DAEMON_STATE_LABELS', async () => {
    const fixtures: DaemonStatusDeps[] = [
      createDeps(),
      createDeps({ probeHealth: vi.fn(async () => RUNNING_HEALTH) }),
      createDeps({
        probeHealth: vi.fn(async () => RUNNING_HEALTH),
        readLatestVersion: vi.fn(async () => '1.187.2'),
      }),
      createDeps({ peekPid: vi.fn(() => ({ running: true, pid: 1 })) }),
      createDeps({
        readSupervisor: vi.fn(async () => ({
          state: supervisorState({
            phase: 'failed',
            failure: { code: 'RESTART_LIMIT_REACHED', detail: 'not_ready' },
          }),
          alive: false,
        })),
      }),
    ];
    for (const deps of fixtures) {
      logSpy.mockClear();
      const snapshot = await run({}, deps);
      expect(printedText()).toContain(`Status: ${DAEMON_STATE_LABELS[snapshot.state]}`);
    }
  });

  it('formats a cli_unsupported prerequisite with the shared reason sentence', async () => {
    const derived = await run({}, createDeps());
    const snapshot: DaemonStatusSnapshot = {
      ...derived,
      state: 'failed',
      failure: {
        code: 'PREREQUISITE_MISSING',
        detail: 'chatroom_cli',
        fallbackCommand: CHATROOM_CLI_INSTALL_COMMAND,
      },
      prerequisites: [
        {
          id: 'chatroom_cli',
          ok: false,
          reason: 'cli_unsupported',
          action: { kind: 'copy_command', command: CHATROOM_CLI_INSTALL_COMMAND },
        },
      ],
    };

    expect(formatDaemonStatusText(snapshot)).toBe(
      [
        'Status: Daemon needs attention',
        'Checked URL: http://127.0.0.1:18765',
        'Installed CLI: 1.187.1',
        'Daemon version: unknown',
        'Automatic restarts: 0',
        'Last restart: never',
        'Prerequisite: chatroom_cli (cli_unsupported) — The chatroom CLI is too old for this app. Update it, then check again.',
        `Run: ${CHATROOM_CLI_INSTALL_COMMAND}`,
      ].join('\n')
    );
  });

  it('rejects an unknown --format value', async () => {
    await expect(
      daemonStatus({ daemonUrl: DAEMON_URL, format: 'yaml' }, createDeps())
    ).rejects.toThrow('--format must be text or json');
  });

  it('only reads: every dependency is called read-only once per status', async () => {
    const deps = createDeps();
    await run({}, deps);

    expect(deps.probeHealth).toHaveBeenCalledTimes(1);
    expect(deps.readSupervisor).toHaveBeenCalledTimes(1);
    expect(deps.peekPid).toHaveBeenCalledTimes(1);
    expect(deps.readAuth).toHaveBeenCalledTimes(1);
    expect(deps.checkNpm).toHaveBeenCalledTimes(1);
    expect(deps.readLatestVersion).toHaveBeenCalledTimes(1);
  });
});
