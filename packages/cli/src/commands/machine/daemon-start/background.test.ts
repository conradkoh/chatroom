import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseDaemonCommandResult } from '@workspace/shared/domain/daemon-lifecycle';
import type { DaemonHealthView } from '@workspace/shared/domain/daemon-lifecycle';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { daemonStartBackground } from './background.js';
import type { DaemonSupervisorState } from '../../../daemon/domain/entities/daemon-supervisor-state.js';
import type { DaemonActionDeps } from '../daemon-action-deps.js';
import type { DaemonStatusDeps } from '../daemon-status.js';

const USER_DIR_ENV = ['HO', 'ME'].join('');
const DAEMON_URL = 'http://127.0.0.1:18765';
const CONVEX_URL = 'https://chatroom-cloud.duskfare.com';
const OLD_HEALTH: DaemonHealthView = {
  reachable: true,
  serviceMatched: true,
  version: '1.187.1',
  pid: 5_000,
};
const UNREACHABLE: DaemonHealthView = {
  reachable: false,
  serviceMatched: false,
  version: null,
  pid: null,
};

vi.mock('../../../infrastructure/convex/client.js', () => ({
  getConvexUrl: vi.fn(() => CONVEX_URL),
}));

function supervisorState(overrides: Partial<DaemonSupervisorState> = {}): DaemonSupervisorState {
  return {
    version: 1,
    runId: 'run-1',
    supervisorPid: 4_000,
    supervisorStartMarker: 'marker',
    workerPid: 5_000,
    phase: 'starting',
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
};

type ActionHarness = {
  deps: DaemonActionDeps;
  spawn: ReturnType<
    typeof vi.fn<(command: string, args: readonly string[], options: SpawnOptions) => ChildProcess>
  >;
  unref: ReturnType<typeof vi.fn>;
  status: DaemonStatusDeps;
};

function createActionDeps(
  scenario: () => StatusScenario,
  options: { platform?: NodeJS.Platform } = {}
): ActionHarness {
  let clock = 1_000_000;
  const unref = vi.fn();
  const spawn = vi.fn(
    (_command: string, _args: readonly string[], _options: SpawnOptions) =>
      ({ pid: 9_000, unref }) as unknown as ChildProcess
  );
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
    stopDaemon: vi.fn(async () => undefined),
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
  return { deps, spawn, unref, status };
}

describe('daemonStartBackground', () => {
  let home: string;
  let logSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'chatroom-bg-start-'));
    vi.stubEnv(USER_DIR_ENV, home);
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(home, { recursive: true, force: true });
  });

  it('spawns a detached supervisor and exits 0 when the daemon runs', async () => {
    const h = createActionDeps(() => ({
      health: OLD_HEALTH,
      supervisor: { state: supervisorState({ phase: 'running' }), alive: true },
    }));

    const result = await daemonStartBackground(
      { ownerUserId: 'user-1', daemonUrl: DAEMON_URL },
      h.deps
    );

    expect(result).toEqual({ exitCode: 0 });
    expect(h.spawn).toHaveBeenCalledOnce();
    const [command, args, options] = h.spawn.mock.calls[0];
    expect(command).toBe(process.execPath);
    expect(args).toEqual([
      '/repo/dist/index.js',
      'machine',
      'daemon',
      'supervise',
      '--daemon-url',
      DAEMON_URL,
      '--owner-user-id',
      'user-1',
    ]);
    expect(options.detached).toBe(true);
    const stdio = options.stdio;
    if (!Array.isArray(stdio)) throw new Error('stdio must be an array');
    expect(stdio[0]).toBe('ignore');
    expect(typeof stdio[1]).toBe('number');
    expect(stdio[2]).toBe(stdio[1]);
    expect(options.env?.CHATROOM_LOCAL_WEB_PORT).toBe('18765');
    expect(options.env?.CHATROOM_CONVEX_URL).toBeUndefined();
    expect(h.unref).toHaveBeenCalledOnce();
    expect(String(logSpy.mock.calls[0]?.[0])).toContain('Status: Daemon running and current');
  });

  it('prints a failed START_TIMEOUT result and exits 1 at the deadline', async () => {
    const h = createActionDeps(() => ({
      supervisor: { state: supervisorState({ phase: 'starting' }), alive: true },
    }));

    const result = await daemonStartBackground({ daemonUrl: DAEMON_URL, format: 'json' }, h.deps);

    expect(result).toEqual({ exitCode: 1 });
    const line = String(logSpy.mock.calls[0]?.[0]);
    expect(line).not.toContain('\n');
    const parsed = parseDaemonCommandResult(JSON.parse(line));
    expect(parsed?.ok).toBe(false);
    expect(parsed?.snapshot.state).toBe('failed');
    expect(parsed?.snapshot.failure).toEqual({
      code: 'START_TIMEOUT',
      detail: null,
      fallbackCommand: 'chatroom machine daemon start --owner-user-id user-1',
    });
  });

  it('returns failed with START_FAILED when the supervisor stops before ready', async () => {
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

    const result = await daemonStartBackground(
      { ownerUserId: 'owner-7', daemonUrl: DAEMON_URL, format: 'json' },
      h.deps
    );

    expect(result).toEqual({ exitCode: 1 });
    const parsed = parseDaemonCommandResult(JSON.parse(String(logSpy.mock.calls[0]?.[0])));
    expect(parsed?.ok).toBe(false);
    expect(parsed?.snapshot.state).toBe('failed');
    expect(parsed?.snapshot.failure).toEqual({
      code: 'START_FAILED',
      detail: null,
      fallbackCommand: 'chatroom machine daemon start --owner-user-id owner-7',
    });
  });

  it('returns failed when the supervisor reaches the restart limit', async () => {
    let calls = 0;
    const h = createActionDeps(() => {
      calls += 1;
      if (calls === 1) return {};
      return {
        supervisor: {
          state: supervisorState({
            runId: 'run-2',
            phase: 'failed',
            failure: { code: 'RESTART_LIMIT_REACHED', detail: 'exit_code=1' },
          }),
          alive: false,
        },
      };
    });

    const result = await daemonStartBackground({ daemonUrl: DAEMON_URL, format: 'json' }, h.deps);

    expect(result).toEqual({ exitCode: 1 });
    const parsed = parseDaemonCommandResult(JSON.parse(String(logSpy.mock.calls[0]?.[0])));
    expect(parsed?.ok).toBe(false);
    expect(parsed?.snapshot.state).toBe('failed');
    expect(parsed?.snapshot.failure).toEqual({
      code: 'RESTART_LIMIT_REACHED',
      detail: 'exit_code=1',
      fallbackCommand: 'chatroom machine daemon start --owner-user-id user-1',
    });
  });

  it('keeps a prerequisite failure named by the derived status', async () => {
    let calls = 0;
    const h = createActionDeps(() => {
      calls += 1;
      if (calls === 1) return {};
      return {
        health: OLD_HEALTH,
        supervisor: { state: supervisorState({ phase: 'running' }), alive: true },
      };
    });
    h.status.readAuth = vi.fn(async () => ({
      authenticated: false,
      session: 'invalid' as const,
      userId: 'user-1',
      machineOwnership: 'owned' as const,
    }));

    const result = await daemonStartBackground(
      { ownerUserId: 'user-1', daemonUrl: DAEMON_URL, format: 'json' },
      h.deps
    );

    expect(result).toEqual({ exitCode: 1 });
    const parsed = parseDaemonCommandResult(JSON.parse(String(logSpy.mock.calls[0]?.[0])));
    expect(parsed?.ok).toBe(false);
    expect(parsed?.snapshot.state).toBe('failed');
    expect(parsed?.snapshot.failure).toEqual({
      code: 'PREREQUISITE_MISSING',
      detail: 'sign_in',
      fallbackCommand: 'chatroom auth login --owner-user-id user-1',
    });
  });

  it('spawns nothing when the daemon URL is not local', async () => {
    const h = createActionDeps(() => ({ health: OLD_HEALTH }));

    const result = await daemonStartBackground(
      { daemonUrl: 'http://192.168.1.20:18765', format: 'json' },
      h.deps
    );

    expect(result).toEqual({ exitCode: 1 });
    expect(h.spawn).not.toHaveBeenCalled();
    expect(h.status.probeHealth).not.toHaveBeenCalled();
    const parsed = parseDaemonCommandResult(JSON.parse(String(logSpy.mock.calls[0]?.[0])));
    expect(parsed?.ok).toBe(false);
    expect(parsed?.snapshot.daemonUrlIssue).toBe('not_local');
  });

  it('refuses detached starts on win32', async () => {
    const h = createActionDeps(() => ({ health: OLD_HEALTH }), { platform: 'win32' });

    const result = await daemonStartBackground({ daemonUrl: DAEMON_URL }, h.deps);

    expect(result).toEqual({ exitCode: 1 });
    expect(h.spawn).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      'Detached supervised starts are not supported on Windows.'
    );
  });

  it('rejects an unknown format', async () => {
    const h = createActionDeps(() => ({}));
    await expect(
      daemonStartBackground({ daemonUrl: DAEMON_URL, format: 'yaml' }, h.deps)
    ).rejects.toThrow('--format must be text or json');
  });
});
