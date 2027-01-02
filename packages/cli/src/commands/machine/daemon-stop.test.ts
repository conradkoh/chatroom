import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { daemonStop, stopDaemonCore } from './daemon-stop.js';
import type { DaemonStopDeps } from './daemon-stop.js';
import type { DaemonSupervisorState } from '../../daemon/domain/entities/daemon-supervisor-state.js';

function supervisorState(overrides: Partial<DaemonSupervisorState> = {}): DaemonSupervisorState {
  return {
    version: 1,
    runId: 'run-1',
    supervisorPid: 4_000,
    supervisorStartMarker: 'marker',
    workerPid: 5_000,
    phase: 'running',
    restartCount: 2,
    lastRestartAt: 1_700_000_000_000,
    consecutiveCrashes: 1,
    maxConsecutiveRestarts: 5,
    lastFailure: { code: 'exited', exitCode: 1, signal: null },
    failure: { code: 'RESTART_LIMIT_REACHED', detail: 'exit_code=1' },
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function createDeps(overrides: Partial<DaemonStopDeps> = {}): DaemonStopDeps {
  return {
    isDaemonRunning: vi.fn(() => ({ running: true, pid: 5_000 })),
    readSupervisorState: vi.fn(() => supervisorState()),
    writeStopRequest: vi.fn(),
    stopExistingDaemons: vi.fn(async () => [5_000]),
    removePid: vi.fn(),
    stopFleetDaemon: vi.fn(async () => ({ wasRunning: false })),
    writeSupervisorState: vi.fn(),
    now: () => 1_700_000_001_000,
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

describe('stopDaemonCore', () => {
  it('writes the stop request for the current run before stopping processes', async () => {
    const calls: string[] = [];
    const deps = createDeps({
      writeStopRequest: vi.fn((runId: string) => calls.push(`marker:${runId}`)),
      stopExistingDaemons: vi.fn(async () => {
        calls.push('stop');
        return [5_000];
      }),
      removePid: vi.fn(() => calls.push('removePid')),
      stopFleetDaemon: vi.fn(async () => {
        calls.push('stopFleet');
        return { wasRunning: false };
      }),
      writeSupervisorState: vi.fn(() => calls.push('state')),
    });

    await stopDaemonCore(deps);

    expect(calls).toEqual(['marker:run-1', 'stop', 'removePid', 'stopFleet', 'state']);
  });

  it('marks the supervisor state stopped and clears the failure', async () => {
    const writeSupervisorState = vi.fn();
    const deps = createDeps({ writeSupervisorState });

    await stopDaemonCore(deps);

    expect(deps.writeStopRequest).toHaveBeenCalledWith('run-1');
    expect(writeSupervisorState).toHaveBeenCalledWith({
      ...supervisorState(),
      phase: 'stopped',
      failure: null,
      workerPid: null,
      updatedAt: 1_700_000_001_000,
    });
  });

  it('writes no marker and no state without a supervisor state file', async () => {
    const deps = createDeps({ readSupervisorState: vi.fn(() => null) });

    await stopDaemonCore(deps);

    expect(deps.writeStopRequest).not.toHaveBeenCalled();
    expect(deps.writeSupervisorState).not.toHaveBeenCalled();
    expect(deps.stopExistingDaemons).toHaveBeenCalledOnce();
    expect(deps.removePid).toHaveBeenCalledOnce();
    expect(deps.stopFleetDaemon).toHaveBeenCalledOnce();
  });
});

describe('daemonStop output', () => {
  it('reports when no daemon is running', async () => {
    const deps = createDeps({
      isDaemonRunning: vi.fn(() => ({ running: false, pid: null })),
      readSupervisorState: vi.fn(() => null),
      stopExistingDaemons: vi.fn(async () => []),
      stopFleetDaemon: vi.fn(async () => ({ wasRunning: false })),
    });

    await daemonStop(deps);

    expect(logSpy.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      '⚪ Daemon is not running',
    ]);
  });

  it('prints the existing stopped messages', async () => {
    await daemonStop(createDeps({ stopFleetDaemon: vi.fn(async () => ({ wasRunning: true })) }));

    expect(logSpy.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      '✅ Daemon stopped',
      '✅ Workspace host daemon stopped',
    ]);
  });

  it('prints the PID line when only the PID file named a daemon', async () => {
    await daemonStop(
      createDeps({
        stopExistingDaemons: vi.fn(async () => []),
        removePid: vi.fn(),
        stopFleetDaemon: vi.fn(async () => ({ wasRunning: false })),
      })
    );

    expect(logSpy.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      'Stopping daemon (PID: 5000)...',
      '✅ Daemon stopped',
    ]);
  });
});
