import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  CHATROOM_CLI_INSTALL_COMMAND,
  parseDaemonCommandResult,
} from '@workspace/shared/domain/daemon-lifecycle';
import type { DaemonHealthView } from '@workspace/shared/domain/daemon-lifecycle';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DaemonActionDeps } from './daemon-action-deps.js';
import type { DaemonStatusDeps } from './daemon-status.js';
import { daemonUpdate } from './daemon-update.js';
import type { DaemonSupervisorState } from '../../infrastructure/machine/daemon-supervisor-state.js';
import type { CliUpdateResult } from '../update/index.js';

const USER_DIR_ENV = ['HO', 'ME'].join('');
const DAEMON_URL = 'http://127.0.0.1:18765';
const CONVEX_URL = 'https://chatroom-cloud.duskfare.com';
const OLD_HEALTH: DaemonHealthView = {
  reachable: true,
  serviceMatched: true,
  version: '1.187.1',
  pid: 5_000,
};
const NEW_HEALTH: DaemonHealthView = {
  reachable: true,
  serviceMatched: true,
  version: '1.187.2',
  pid: 6_000,
};
const UNREACHABLE: DaemonHealthView = {
  reachable: false,
  serviceMatched: false,
  version: null,
  pid: null,
};

vi.mock('../../infrastructure/convex/client.js', () => ({
  getConvexUrl: vi.fn(() => CONVEX_URL),
}));

function supervisorState(overrides: Partial<DaemonSupervisorState> = {}): DaemonSupervisorState {
  return {
    version: 1,
    runId: 'run-old',
    supervisorPid: 4_000,
    supervisorStartMarker: 'marker',
    workerPid: 5_000,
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

type StatusScenario = {
  health?: DaemonHealthView;
  supervisor?: { state: DaemonSupervisorState | null; alive: boolean };
  pid?: { running: boolean; pid: number | null };
  cliVersion?: string;
  latestVersion?: string;
};

const UPDATE_OK: CliUpdateResult = {
  ok: true,
  status: 'updated',
  fromVersion: '1.187.1',
  toVersion: '1.187.2',
};

function createActionDeps(
  scenario: () => StatusScenario,
  options: {
    platform?: NodeJS.Platform;
    runUpdate?: () => Promise<CliUpdateResult>;
  } = {}
): {
  deps: DaemonActionDeps;
  spawn: ReturnType<
    typeof vi.fn<(command: string, args: readonly string[], options: SpawnOptions) => ChildProcess>
  >;
  stopDaemon: ReturnType<typeof vi.fn>;
  runUpdate: ReturnType<typeof vi.fn>;
} {
  let clock = 1_000_000;
  const spawn = vi.fn(
    (_command: string, _args: readonly string[], _options: SpawnOptions) =>
      ({ pid: 9_000, unref: vi.fn() }) as unknown as ChildProcess
  );
  const stopDaemon = vi.fn(async () => undefined);
  const runUpdate = vi.fn(options.runUpdate ?? (async () => UPDATE_OK));
  const status: DaemonStatusDeps = {
    probeHealth: vi.fn(async () => scenario().health ?? UNREACHABLE),
    readSupervisor: vi.fn(async () => scenario().supervisor ?? { state: null, alive: false }),
    peekPid: vi.fn(() => scenario().pid ?? { running: false, pid: null }),
    readAuth: vi.fn(async () => ({
      authenticated: true,
      session: 'valid' as const,
      userId: 'user-1',
      machineOwnership: 'owned' as const,
    })),
    checkNpm: vi.fn(async () => true),
    readLatestVersion: vi.fn(async () => scenario().latestVersion ?? '1.187.1'),
    getCliVersion: vi.fn(() => scenario().cliVersion ?? '1.187.1'),
    getNodeVersion: vi.fn(() => 'v22.16.0'),
    platform: options.platform ?? ('darwin' as NodeJS.Platform),
    now: () => clock,
  };
  const deps: DaemonActionDeps = {
    status,
    spawn,
    resolveEntry: () => '/repo/dist/index.js',
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => clock,
    stopDaemon,
    runUpdate,
    convexUrl: () => CONVEX_URL,
    resolvePort: () => 18765,
    platform: options.platform ?? ('darwin' as NodeJS.Platform),
  };
  return { deps, spawn, stopDaemon, runUpdate };
}

describe('daemonUpdate', () => {
  let home: string;
  let logSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'chatroom-update-'));
    vi.stubEnv(USER_DIR_ENV, home);
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(home, { recursive: true, force: true });
  });

  it('updates the CLI, restarts an active daemon, and returns a running snapshot', async () => {
    let updated = false;
    const h = createActionDeps(
      () =>
        updated
          ? {
              health: NEW_HEALTH,
              supervisor: { state: supervisorState({ runId: 'run-new' }), alive: true },
              cliVersion: '1.187.2',
              latestVersion: '1.187.2',
            }
          : {
              health: OLD_HEALTH,
              supervisor: { state: supervisorState(), alive: true },
            },
      {
        runUpdate: async () => {
          updated = true;
          return UPDATE_OK;
        },
      }
    );

    const result = await daemonUpdate({ ownerUserId: 'user-1', daemonUrl: DAEMON_URL }, h.deps);

    expect(result.exitCode).toBe(0);
    expect(result.snapshot.state).toBe('running_and_current');
    expect(result.snapshot.cliVersion).toBe('1.187.2');
    expect(result.snapshot.daemonVersion).toBe('1.187.2');
    expect(h.runUpdate).toHaveBeenCalledOnce();
    expect(h.stopDaemon).toHaveBeenCalledOnce();
    expect(h.spawn).toHaveBeenCalledOnce();
    expect(String(logSpy.mock.calls[0]?.[0])).toContain('Status: Daemon running and current');
  });

  it.each([
    ['npm_not_available', 'UPDATE_NPM_NOT_AVAILABLE', 'npm is not available'],
    ['version_check_failed', 'UPDATE_VERSION_CHECK_FAILED', 'Could not check the latest version'],
    ['update_failed', 'UPDATE_INSTALL_FAILED', 'EACCES: permission denied'],
  ] as const)(
    'maps %s to %s without restarting the daemon',
    async (code, expectedCode, message) => {
      const outcome: CliUpdateResult = { ok: false, code, message };
      const h = createActionDeps(
        () => ({
          health: OLD_HEALTH,
          supervisor: { state: supervisorState(), alive: true },
        }),
        { runUpdate: async () => outcome }
      );

      const result = await daemonUpdate({ daemonUrl: DAEMON_URL, format: 'json' }, h.deps);

      expect(result.exitCode).toBe(1);
      expect(result.snapshot.state).toBe('failed');
      expect(result.snapshot.failure).toEqual({
        code: expectedCode,
        detail: message,
        fallbackCommand: CHATROOM_CLI_INSTALL_COMMAND,
      });
      expect(h.stopDaemon).not.toHaveBeenCalled();
      expect(h.spawn).not.toHaveBeenCalled();
      const parsed = parseDaemonCommandResult(JSON.parse(String(logSpy.mock.calls[0]?.[0])));
      expect(parsed?.ok).toBe(false);
      expect(parsed?.snapshot.failure?.code).toBe(expectedCode);
    }
  );

  it('returns UPDATE_RESTART_FAILED when the restarted daemon does not run', async () => {
    let phase: 'before' | 'after' = 'before';
    let readsAfter = 0;
    const h = createActionDeps(
      () => {
        if (phase === 'before') {
          return {
            health: OLD_HEALTH,
            supervisor: { state: supervisorState(), alive: true },
          };
        }
        readsAfter += 1;
        if (readsAfter === 1) return {};
        return {
          health: UNREACHABLE,
          supervisor: {
            state: supervisorState({ runId: 'run-2', phase: 'stopped', workerPid: null }),
            alive: false,
          },
          cliVersion: '1.187.2',
          latestVersion: '1.187.2',
        };
      },
      {
        runUpdate: async () => {
          phase = 'after';
          return UPDATE_OK;
        },
      }
    );

    const result = await daemonUpdate(
      { ownerUserId: 'user-1', daemonUrl: DAEMON_URL, format: 'json' },
      h.deps
    );

    expect(result.exitCode).toBe(1);
    expect(result.snapshot.failure).toEqual({
      code: 'UPDATE_RESTART_FAILED',
      detail: null,
      fallbackCommand: 'chatroom machine daemon start --owner-user-id user-1',
    });
    const parsed = parseDaemonCommandResult(JSON.parse(String(logSpy.mock.calls[0]?.[0])));
    expect(parsed?.ok).toBe(false);
  });

  it('keeps RESTART_LIMIT_REACHED when the new supervisor hits the limit', async () => {
    let phase: 'before' | 'after' = 'before';
    let readsAfter = 0;
    const h = createActionDeps(
      () => {
        if (phase === 'before') {
          return {
            health: OLD_HEALTH,
            supervisor: { state: supervisorState(), alive: true },
          };
        }
        readsAfter += 1;
        if (readsAfter === 1) return {};
        return {
          health: UNREACHABLE,
          supervisor: {
            state: supervisorState({
              runId: 'run-2',
              phase: 'failed',
              workerPid: null,
              failure: { code: 'RESTART_LIMIT_REACHED', detail: 'exit_code=1' },
            }),
            alive: false,
          },
          cliVersion: '1.187.2',
          latestVersion: '1.187.2',
        };
      },
      {
        runUpdate: async () => {
          phase = 'after';
          return UPDATE_OK;
        },
      }
    );

    const result = await daemonUpdate({ daemonUrl: DAEMON_URL }, h.deps);

    expect(result.exitCode).toBe(1);
    expect(result.snapshot.failure?.code).toBe('RESTART_LIMIT_REACHED');
    expect(result.snapshot.failure?.detail).toBe('exit_code=1');
  });

  it('updates the CLI and leaves the daemon stopped when it was not running', async () => {
    let updated = false;
    const h = createActionDeps(
      () => ({
        cliVersion: updated ? '1.187.2' : '1.187.1',
        latestVersion: updated ? '1.187.2' : '1.187.1',
      }),
      {
        runUpdate: async () => {
          updated = true;
          return UPDATE_OK;
        },
      }
    );

    const result = await daemonUpdate({ daemonUrl: DAEMON_URL, format: 'json' }, h.deps);

    expect(result.exitCode).toBe(0);
    expect(result.snapshot.state).toBe('installed_and_stopped');
    expect(result.snapshot.cliVersion).toBe('1.187.2');
    expect(h.stopDaemon).not.toHaveBeenCalled();
    expect(h.spawn).not.toHaveBeenCalled();
    const parsed = parseDaemonCommandResult(JSON.parse(String(logSpy.mock.calls[0]?.[0])));
    expect(parsed?.ok).toBe(true);
  });

  it('treats an alive supervisor as an active daemon', async () => {
    let phase: 'before' | 'after' = 'before';
    const h = createActionDeps(
      () =>
        phase === 'before'
          ? {
              supervisor: {
                state: supervisorState({ phase: 'waiting_restart' }),
                alive: true,
              },
            }
          : { health: NEW_HEALTH, cliVersion: '1.187.2', latestVersion: '1.187.2' },
      {
        runUpdate: async () => {
          phase = 'after';
          return UPDATE_OK;
        },
      }
    );

    const result = await daemonUpdate({ daemonUrl: DAEMON_URL }, h.deps);

    expect(h.stopDaemon).toHaveBeenCalledOnce();
    expect(h.spawn).toHaveBeenCalledOnce();
    expect(result.snapshot.state).toBe('running_and_current');
  });

  it('refuses on win32 without updating or restarting', async () => {
    const h = createActionDeps(() => ({ health: OLD_HEALTH }), { platform: 'win32' });

    const result = await daemonUpdate({ daemonUrl: DAEMON_URL }, h.deps);

    expect(result.exitCode).toBe(1);
    expect(h.runUpdate).not.toHaveBeenCalled();
    expect(h.stopDaemon).not.toHaveBeenCalled();
    expect(h.spawn).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      'Detached supervised starts are not supported on Windows.'
    );
  });
});
