import { describe, expect, it } from 'vitest';

import { createMainSupervisor } from './main-supervisor.js';
import type {
  MainSupervisor,
  MainSupervisorDeps,
  SupervisorWorkerExit,
} from './main-supervisor.js';
import type { DaemonSupervisorState } from '../../infrastructure/machine/daemon-supervisor-state.js';

type WorkerRecord = {
  pid: number;
  resolveExit: (exit: SupervisorWorkerExit) => void;
};

type HarnessOptions = {
  readyTimeoutMs?: number;
  stableRunMs?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  maxRestarts?: number;
  probeReady?: (pid: number, call: number) => boolean;
};

type Harness = {
  createSupervisor(): MainSupervisor;
  requestStop(): void;
  emitSignal(): void;
  resolveWorker(index: number, exit: SupervisorWorkerExit): void;
  setStopFile(value: boolean): void;
  now(): number;
  writes: DaemonSupervisorState[];
  kills: { pid: number; signal: NodeJS.Signals }[];
  spawnPids: number[];
  sleeps: number[];
  stopFileReads: number;
  unsubscribed: boolean;
  onWrite: ((state: DaemonSupervisorState) => void) | null;
  onClock: ((now: number) => void) | null;
  workers: WorkerRecord[];
};

function createHarness(options: HarnessOptions = {}): Harness {
  const readyTimeoutMs = options.readyTimeoutMs ?? 30_000;
  const stableRunMs = options.stableRunMs ?? 300_000;
  const baseDelayMs = options.baseDelayMs ?? 30_000;
  const maxDelayMs = options.maxDelayMs ?? 300_000;
  const maxRestarts = options.maxRestarts ?? 5;

  let clock = 1_000_000;
  let nextPid = 5_000;
  let probeCalls = 0;
  let supervisor: MainSupervisor | null = null;
  let stopHandler: (() => void) | null = null;
  let stopFile = false;

  const workers: WorkerRecord[] = [];
  const harness: Harness = {
    createSupervisor: () => {
      supervisor = createMainSupervisor(deps);
      return supervisor;
    },
    requestStop: () => supervisor?.requestStop(),
    emitSignal: () => stopHandler?.(),
    resolveWorker: (index, exit) => {
      const worker = workers[index];
      if (worker === undefined) throw new Error(`No worker at index ${index}`);
      worker.resolveExit(exit);
    },
    setStopFile: (value) => {
      stopFile = value;
    },
    now: () => clock,
    writes: [],
    kills: [],
    spawnPids: [],
    sleeps: [],
    stopFileReads: 0,
    unsubscribed: false,
    onWrite: null,
    onClock: null,
    workers,
  };

  const deps: MainSupervisorDeps = {
    runId: 'run-1',
    supervisorPid: 4_000,
    startMarker: 'start-marker',
    readyTimeoutMs,
    stableRunMs,
    baseDelayMs,
    maxDelayMs,
    maxRestarts,
    now: () => clock,
    sleep: (ms) => {
      harness.sleeps.push(ms);
      clock += ms;
      harness.onClock?.(clock);
      return Promise.resolve('elapsed');
    },
    spawnWorker: () => {
      const pid = nextPid;
      nextPid += 1;
      let resolve!: (exit: SupervisorWorkerExit) => void;
      const exited = new Promise<SupervisorWorkerExit>((res) => {
        resolve = res;
      });
      workers.push({ pid, resolveExit: resolve });
      harness.spawnPids.push(pid);
      return { pid, exited };
    },
    probeReady: (pid) => {
      probeCalls += 1;
      return Promise.resolve(options.probeReady?.(pid, probeCalls) ?? true);
    },
    killWorker: (pid, signal) => {
      harness.kills.push({ pid, signal });
      const index = workers.findIndex((worker) => worker.pid === pid);
      if (index >= 0) harness.resolveWorker(index, { code: null, signal });
    },
    readStopRequest: () => {
      harness.stopFileReads += 1;
      return stopFile;
    },
    writeState: (state) => {
      harness.writes.push(state);
      harness.onWrite?.(state);
    },
    onStopSignal: (handler) => {
      stopHandler = handler;
      return () => {
        stopHandler = null;
        harness.unsubscribed = true;
      };
    },
  };

  return harness;
}

describe('createMainSupervisor', () => {
  it('becomes running on a ready worker and stops on a stop signal', async () => {
    const h = createHarness();
    h.onWrite = (state) => {
      if (state.phase === 'running') h.requestStop();
    };
    const supervisor = h.createSupervisor();

    await expect(supervisor.run()).resolves.toEqual({ exitCode: 0 });

    expect(h.spawnPids).toHaveLength(1);
    expect(h.writes.map((state) => [state.phase, state.workerPid])).toEqual([
      ['starting', null],
      ['starting', h.spawnPids[0]],
      ['running', h.spawnPids[0]],
      ['stopped', null],
    ]);
    expect(h.writes.every((state) => state.runId === 'run-1')).toBe(true);
    expect(h.stopFileReads).toBeGreaterThan(0);
    expect(h.unsubscribed).toBe(true);
    expect(h.kills).toEqual([{ pid: h.spawnPids[0], signal: 'SIGTERM' }]);
  });

  it('restarts a crashed worker after the base delay and records restart history', async () => {
    const h = createHarness();
    let restartedAt: number | null = null;
    let clockAtRestart: number | null = null;
    h.onWrite = (state) => {
      if (state.phase === 'running') {
        h.resolveWorker(0, { code: 1, signal: null });
      }
      if (state.phase === 'starting' && state.restartCount === 1) {
        restartedAt = state.lastRestartAt;
        clockAtRestart = h.now();
        h.requestStop();
      }
    };
    const supervisor = h.createSupervisor();

    await expect(supervisor.run()).resolves.toEqual({ exitCode: 0 });

    expect(h.spawnPids).toHaveLength(2);
    const waiting = h.writes.find((state) => state.phase === 'waiting_restart');
    expect(waiting).toMatchObject({
      workerPid: null,
      consecutiveCrashes: 1,
      lastFailure: { code: 'exited', exitCode: 1, signal: null },
    });
    expect(h.sleeps).toContain(30_000);
    expect(restartedAt).not.toBeNull();
    expect(restartedAt).toBe(clockAtRestart);
    const restarted = h.writes.find(
      (state) => state.phase === 'starting' && state.restartCount === 1
    );
    expect(restarted?.lastRestartAt).toBe(restartedAt);
  });

  it('backs off 30, 60, 120, 240, 300 s and fails after the fifth restart', async () => {
    const h = createHarness();
    h.onWrite = (state) => {
      if (state.phase === 'running') {
        const index = h.writes.filter((entry) => entry.phase === 'running').length - 1;
        h.resolveWorker(index, { code: 1, signal: null });
      }
    };
    const supervisor = h.createSupervisor();

    await expect(supervisor.run()).resolves.toEqual({ exitCode: 1 });

    expect(h.sleeps.filter((ms) => ms !== 250)).toEqual([
      30_000, 60_000, 120_000, 240_000, 300_000,
    ]);
    expect(h.spawnPids).toHaveLength(6);
    expect(h.writes.filter((state) => state.phase === 'waiting_restart')).toHaveLength(5);
    const last = h.writes.at(-1);
    expect(last).toMatchObject({
      phase: 'failed',
      workerPid: null,
      restartCount: 5,
      consecutiveCrashes: 6,
      failure: { code: 'RESTART_LIMIT_REACHED', detail: 'exit_code=1' },
    });
  });

  it('records a signal detail for a signalled crash', async () => {
    const h = createHarness({ maxRestarts: 0 });
    h.onWrite = (state) => {
      if (state.phase === 'running') {
        h.resolveWorker(0, { code: null, signal: 'SIGKILL' });
      }
    };
    const supervisor = h.createSupervisor();

    await expect(supervisor.run()).resolves.toEqual({ exitCode: 1 });

    expect(h.writes.at(-1)).toMatchObject({
      phase: 'failed',
      failure: { code: 'RESTART_LIMIT_REACHED', detail: 'signal=SIGKILL' },
      lastFailure: { code: 'signalled', exitCode: null, signal: 'SIGKILL' },
    });
  });

  it('treats a zero exit without a stop request as a crash', async () => {
    const h = createHarness({ maxRestarts: 0 });
    h.onWrite = (state) => {
      if (state.phase === 'running') {
        h.resolveWorker(0, { code: 0, signal: null });
      }
    };
    const supervisor = h.createSupervisor();

    await expect(supervisor.run()).resolves.toEqual({ exitCode: 1 });

    expect(h.writes.at(-1)).toMatchObject({
      phase: 'failed',
      failure: { code: 'RESTART_LIMIT_REACHED', detail: 'exit_code=0' },
    });
  });

  it('kills a worker that does not become ready and counts it as a crash', async () => {
    const h = createHarness({
      probeReady: () => false,
      readyTimeoutMs: 500,
      maxRestarts: 1,
    });
    const supervisor = h.createSupervisor();

    await expect(supervisor.run()).resolves.toEqual({ exitCode: 1 });

    expect(h.kills.map((entry) => entry.signal)).toContain('SIGTERM');
    expect(h.writes.at(-1)).toMatchObject({
      phase: 'failed',
      failure: { code: 'RESTART_LIMIT_REACHED', detail: 'not_ready' },
      lastFailure: { code: 'not_ready', exitCode: null, signal: null },
    });
    expect(h.spawnPids).toHaveLength(2);
  });

  it('resets consecutive crashes after a five-minute stable run', async () => {
    const h = createHarness({ maxRestarts: 3 });
    let runningCount = 0;
    let secondReadyAt: number | null = null;
    let secondCrashed = false;
    h.onWrite = (state) => {
      if (state.phase === 'running') {
        runningCount += 1;
        if (runningCount === 1) h.resolveWorker(0, { code: 1, signal: null });
        if (runningCount === 2) secondReadyAt = h.now();
      }
      if (state.phase === 'starting' && state.restartCount === 2) h.requestStop();
    };
    h.onClock = (now) => {
      if (secondReadyAt !== null && !secondCrashed && now >= secondReadyAt + 300_000) {
        secondCrashed = true;
        h.resolveWorker(1, { code: 1, signal: null });
      }
    };
    const supervisor = h.createSupervisor();

    await expect(supervisor.run()).resolves.toEqual({ exitCode: 0 });

    const runningCountAtReset = h.writes.filter(
      (state) => state.phase === 'running' && state.consecutiveCrashes === 0
    ).length;
    expect(runningCountAtReset).toBeGreaterThanOrEqual(2);
    const waitingDelays = h.sleeps.filter((ms) => ms >= 30_000 && ms !== 250);
    expect(waitingDelays.slice(0, 2)).toEqual([30_000, 30_000]);
    expect(h.spawnPids).toHaveLength(3);
  });

  it('stops without restart when a stop signal arrives during the backoff wait', async () => {
    const h = createHarness();
    h.onWrite = (state) => {
      if (state.phase === 'running') h.resolveWorker(0, { code: 1, signal: null });
      if (state.phase === 'waiting_restart') h.emitSignal();
    };
    const supervisor = h.createSupervisor();

    await expect(supervisor.run()).resolves.toEqual({ exitCode: 0 });

    expect(h.spawnPids).toHaveLength(1);
    expect(h.sleeps).not.toContain(30_000);
    expect(h.writes.at(-1)).toMatchObject({ phase: 'stopped', failure: null, workerPid: null });
  });

  it('stops when a stop request file appears during the run', async () => {
    const h = createHarness();
    h.onWrite = (state) => {
      if (state.phase === 'running') h.setStopFile(true);
    };
    const supervisor = h.createSupervisor();

    await expect(supervisor.run()).resolves.toEqual({ exitCode: 0 });

    expect(h.spawnPids).toHaveLength(1);
    expect(h.writes.some((state) => state.phase === 'waiting_restart')).toBe(false);
    expect(h.writes.at(-1)).toMatchObject({ phase: 'stopped', failure: null });
  });

  it('does not restart when the worker exits after a stop request', async () => {
    const h = createHarness();
    h.onWrite = (state) => {
      if (state.phase === 'running') {
        h.setStopFile(true);
        h.resolveWorker(0, { code: 1, signal: null });
      }
    };
    const supervisor = h.createSupervisor();

    await expect(supervisor.run()).resolves.toEqual({ exitCode: 0 });

    expect(h.spawnPids).toHaveLength(1);
    expect(h.writes.at(-1)).toMatchObject({ phase: 'stopped', failure: null });
  });

  it('stops when a stop signal arrives before readiness', async () => {
    const h = createHarness({ probeReady: () => false });
    h.onWrite = (state) => {
      if (state.phase === 'starting' && state.workerPid !== null) h.emitSignal();
    };
    const supervisor = h.createSupervisor();

    await expect(supervisor.run()).resolves.toEqual({ exitCode: 0 });

    expect(h.writes.at(-1)).toMatchObject({ phase: 'stopped', failure: null, workerPid: null });
    expect(h.spawnPids).toHaveLength(1);
  });
});
