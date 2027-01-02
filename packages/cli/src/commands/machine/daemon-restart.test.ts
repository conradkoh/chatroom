import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseDaemonCommandResult } from '@workspace/shared/domain/daemon-lifecycle';
import type { DaemonHealthView } from '@workspace/shared/domain/daemon-lifecycle';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DaemonActionDeps } from './daemon-action-deps.js';
import { daemonRestart } from './daemon-restart.js';
import type { DaemonStatusDeps } from './daemon-status.js';
import type { DaemonSupervisorState } from '../../daemon/domain/entities/daemon-supervisor-state.js';

const USER_DIR_ENV = ['HO', 'ME'].join('');
const DAEMON_URL = 'http://127.0.0.1:18765';
const CONVEX_URL = 'https://chatroom-cloud.duskfare.com';
const RUNNING_HEALTH: DaemonHealthView = {
  reachable: true,
  serviceMatched: true,
  version: '1.187.1',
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
    restartCount: 5,
    lastRestartAt: 1_700_000_000_000,
    consecutiveCrashes: 2,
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
};

function createActionDeps(
  scenario: () => StatusScenario,
  options: { platform?: NodeJS.Platform; order?: string[] } = {}
): {
  deps: DaemonActionDeps;
  spawn: ReturnType<
    typeof vi.fn<(command: string, args: readonly string[], options: SpawnOptions) => ChildProcess>
  >;
  stopDaemon: ReturnType<typeof vi.fn>;
} {
  let clock = 1_000_000;
  const order = options.order ?? [];
  const spawn = vi.fn((_command: string, _args: readonly string[], _options: SpawnOptions) => {
    order.push('spawn');
    return { pid: 9_000, unref: vi.fn() } as unknown as ChildProcess;
  });
  const stopDaemon = vi.fn(async () => {
    order.push('stop');
  });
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
    readLatestVersion: vi.fn(async () => '1.187.1'),
    getCliVersion: vi.fn(() => '1.187.1'),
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
    runUpdate: vi.fn(async () => ({
      ok: true as const,
      status: 'updated' as const,
      fromVersion: '1.187.1',
      toVersion: '1.187.2',
    })),
    convexUrl: () => CONVEX_URL,
    resolvePort: () => 18765,
    platform: options.platform ?? ('darwin' as NodeJS.Platform),
  };
  return { deps, spawn, stopDaemon };
}

describe('daemonRestart', () => {
  let home: string;
  let logSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'chatroom-restart-'));
    vi.stubEnv(USER_DIR_ENV, home);
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(home, { recursive: true, force: true });
  });

  it('stops the scoped daemon then starts a new supervisor with reset counts', async () => {
    const order: string[] = [];
    let reads = 0;
    const h = createActionDeps(
      () => {
        reads += 1;
        if (reads === 1) {
          return {
            health: RUNNING_HEALTH,
            supervisor: { state: supervisorState({ runId: 'run-old' }), alive: true },
          };
        }
        return {
          health: RUNNING_HEALTH,
          supervisor: {
            state: supervisorState({
              runId: 'run-new',
              restartCount: 0,
              lastRestartAt: null,
              consecutiveCrashes: 0,
            }),
            alive: true,
          },
        };
      },
      { order }
    );

    const result = await daemonRestart({ daemonUrl: DAEMON_URL }, h.deps);

    expect(result.exitCode).toBe(0);
    expect(result.snapshot.state).toBe('running_and_current');
    expect(result.snapshot.restart).toEqual({
      count: 0,
      lastRestartAt: null,
      consecutive: 0,
      limit: 5,
    });
    expect(order).toEqual(['stop', 'spawn']);
    expect(h.stopDaemon).toHaveBeenCalledOnce();
    expect(String(logSpy.mock.calls[0]?.[0])).toContain('Status: Daemon running and current');
  });

  it('starts a supervised daemon even when nothing was running', async () => {
    const h = createActionDeps(() => ({
      health: RUNNING_HEALTH,
      supervisor: { state: supervisorState({ runId: 'run-new', restartCount: 0 }), alive: true },
    }));

    const result = await daemonRestart({ daemonUrl: DAEMON_URL, format: 'json' }, h.deps);

    expect(result.exitCode).toBe(0);
    expect(h.stopDaemon).toHaveBeenCalledOnce();
    expect(h.spawn).toHaveBeenCalledOnce();
    const parsed = parseDaemonCommandResult(JSON.parse(String(logSpy.mock.calls[0]?.[0])));
    expect(parsed?.ok).toBe(true);
  });

  it('returns the failed snapshot when the new supervisor hits the restart limit', async () => {
    let calls = 0;
    const h = createActionDeps(() => {
      calls += 1;
      if (calls === 1) return {};
      return {
        supervisor: {
          state: supervisorState({
            runId: 'run-2',
            phase: 'failed',
            failure: { code: 'RESTART_LIMIT_REACHED', detail: 'not_ready' },
          }),
          alive: false,
        },
      };
    });

    const result = await daemonRestart({ daemonUrl: DAEMON_URL, format: 'json' }, h.deps);

    expect(result.exitCode).toBe(1);
    expect(result.snapshot.state).toBe('failed');
    expect(result.snapshot.failure).toEqual({
      code: 'RESTART_LIMIT_REACHED',
      detail: 'not_ready',
      fallbackCommand: 'chatroom machine daemon start --owner-user-id user-1',
    });
    const parsed = parseDaemonCommandResult(JSON.parse(String(logSpy.mock.calls[0]?.[0])));
    expect(parsed?.ok).toBe(false);
    expect(parsed?.snapshot.failure).toEqual(result.snapshot.failure);
  });

  it('returns failed with RESTART_FAILED when the new supervisor stops before ready', async () => {
    let calls = 0;
    const h = createActionDeps(() => {
      calls += 1;
      if (calls === 1) return {};
      return {
        supervisor: {
          state: supervisorState({ runId: 'run-2', phase: 'stopped', workerPid: null }),
          alive: false,
        },
      };
    });

    const result = await daemonRestart({ daemonUrl: DAEMON_URL, format: 'json' }, h.deps);

    expect(result.exitCode).toBe(1);
    expect(result.snapshot.state).toBe('failed');
    expect(result.snapshot.failure).toEqual({
      code: 'RESTART_FAILED',
      detail: null,
      fallbackCommand: 'chatroom machine daemon start --owner-user-id user-1',
    });
    const parsed = parseDaemonCommandResult(JSON.parse(String(logSpy.mock.calls[0]?.[0])));
    expect(parsed?.ok).toBe(false);
    expect(parsed?.snapshot.failure).toEqual(result.snapshot.failure);
  });

  it('returns failed with RESTART_TIMEOUT at the deadline', async () => {
    const h = createActionDeps(() => ({
      supervisor: { state: supervisorState({ runId: 'run-2', phase: 'starting' }), alive: true },
    }));

    const result = await daemonRestart({ daemonUrl: DAEMON_URL, format: 'json' }, h.deps);

    expect(result.exitCode).toBe(1);
    expect(result.snapshot.state).toBe('failed');
    expect(result.snapshot.failure).toEqual({
      code: 'RESTART_TIMEOUT',
      detail: null,
      fallbackCommand: 'chatroom machine daemon start --owner-user-id user-1',
    });
    const parsed = parseDaemonCommandResult(JSON.parse(String(logSpy.mock.calls[0]?.[0])));
    expect(parsed?.ok).toBe(false);
    expect(parsed?.snapshot.failure).toEqual(result.snapshot.failure);
  });

  it('refuses on win32 without stopping or spawning', async () => {
    const h = createActionDeps(() => ({ health: RUNNING_HEALTH }), { platform: 'win32' });

    const result = await daemonRestart({ daemonUrl: DAEMON_URL }, h.deps);

    expect(result.exitCode).toBe(1);
    expect(h.stopDaemon).not.toHaveBeenCalled();
    expect(h.spawn).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      'Detached supervised starts are not supported on Windows.'
    );
  });
});
