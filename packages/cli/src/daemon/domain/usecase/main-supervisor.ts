/**
 * Machine daemon supervisor core.
 *
 * One supervisor process owns the crash policy for the main daemon worker:
 * readiness wait, restart backoff, restart limit, the stability reset, and the
 * requested-stop path. It spawns one worker at a time and is the single writer
 * of the supervisor state file. Every process, clock and file operation comes
 * through an injected port so the policy is testable without real processes.
 */

import {
  DAEMON_MAX_CONSECUTIVE_RESTARTS,
  DAEMON_READY_TIMEOUT_MS,
  DAEMON_STABLE_RUN_MS,
  DAEMON_SUPERVISION_BASE_DELAY_MS,
  DAEMON_SUPERVISION_MAX_DELAY_MS,
} from '@workspace/shared/domain/daemon-lifecycle';

import type {
  DaemonSupervisorLastFailure,
  DaemonSupervisorState,
} from '../entities/daemon-supervisor-state.js';

export type SupervisorWorkerExit = { code: number | null; signal: NodeJS.Signals | null };

export type SupervisorOutcome =
  | { kind: 'ready' }
  | { kind: 'exit'; code: number | null; signal: NodeJS.Signals | null }
  | { kind: 'not_ready' }
  | { kind: 'stop' };

/** Process, file, clock and signal operations the supervisor needs. */
export interface MainSupervisorPort {
  spawnWorker(input: { runId: string }): {
    pid: number | null;
    exited: Promise<SupervisorWorkerExit>;
  };
  probeReady(workerPid: number): Promise<boolean>;
  killWorker(pid: number, signal: NodeJS.Signals): void;
  readStopRequest(): boolean;
  writeState(state: DaemonSupervisorState): void;
  now(): number;
  sleep(ms: number): Promise<'elapsed' | 'stopped'>;
  onStopSignal(handler: () => void): () => void;
  readyTimeoutMs?: number;
  stableRunMs?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  maxRestarts?: number;
}

export type MainSupervisorDeps = MainSupervisorPort & {
  runId: string;
  supervisorPid: number;
  startMarker: string | null;
  log?(line: string): void;
};

export type MainSupervisor = {
  run(): Promise<{ exitCode: 0 | 1 }>;
  requestStop(): void;
};

const TICK_MS = 250;
const STOP_WORKER_GRACE_MS = 8_000;
const NOT_READY_GRACE_MS = 2_000;

type TrackedWorker = {
  pid: number | null;
  exited: Promise<SupervisorWorkerExit>;
  isExited(): boolean;
  exitValue(): SupervisorWorkerExit | null;
};

function trackWorker(spawned: {
  pid: number | null;
  exited: Promise<SupervisorWorkerExit>;
}): TrackedWorker {
  let exitedFlag = false;
  let exitValue: SupervisorWorkerExit | null = null;
  const exited = spawned.exited.then((value) => {
    exitedFlag = true;
    exitValue = value;
    return value;
  });
  return {
    pid: spawned.pid,
    exited,
    isExited: () => exitedFlag,
    exitValue: () => exitValue,
  };
}

function exitOutcome(worker: TrackedWorker): SupervisorOutcome {
  const value = worker.exitValue() ?? { code: null, signal: null };
  return { kind: 'exit', code: value.code, signal: value.signal };
}

// fallow-ignore-next-line complexity
function describeOutcome(outcome: SupervisorOutcome): string {
  if (outcome.kind === 'not_ready') return 'not_ready';
  if (outcome.kind === 'exit') {
    if (outcome.code !== null) return `exit_code=${outcome.code}`;
    if (outcome.signal !== null) return `signal=${outcome.signal}`;
  }
  return 'exited';
}

// fallow-ignore-next-line complexity
function describeLastFailure(outcome: SupervisorOutcome): DaemonSupervisorLastFailure | null {
  if (outcome.kind === 'not_ready') {
    return { code: 'not_ready', exitCode: null, signal: null };
  }
  if (outcome.kind === 'exit') {
    if (outcome.signal !== null) {
      return { code: 'signalled', exitCode: outcome.code, signal: outcome.signal };
    }
    return { code: 'exited', exitCode: outcome.code, signal: null };
  }
  return null;
}

// fallow-ignore-next-line complexity
export function createMainSupervisor(deps: MainSupervisorDeps): MainSupervisor {
  const readyTimeoutMs = deps.readyTimeoutMs ?? DAEMON_READY_TIMEOUT_MS;
  const stableRunMs = deps.stableRunMs ?? DAEMON_STABLE_RUN_MS;
  const baseDelayMs = deps.baseDelayMs ?? DAEMON_SUPERVISION_BASE_DELAY_MS;
  const maxDelayMs = deps.maxDelayMs ?? DAEMON_SUPERVISION_MAX_DELAY_MS;
  const maxRestarts = deps.maxRestarts ?? DAEMON_MAX_CONSECUTIVE_RESTARTS;
  const log = deps.log ?? ((): void => undefined);

  let state: DaemonSupervisorState = {
    version: 1,
    runId: deps.runId,
    supervisorPid: deps.supervisorPid,
    supervisorStartMarker: deps.startMarker,
    workerPid: null,
    phase: 'starting',
    restartCount: 0,
    lastRestartAt: null,
    consecutiveCrashes: 0,
    maxConsecutiveRestarts: maxRestarts,
    lastFailure: null,
    failure: null,
    updatedAt: deps.now(),
  };
  let stopRequested = false;
  const stopWaiters = new Set<() => void>();

  function write(patch: Partial<DaemonSupervisorState>): void {
    state = { ...state, ...patch, updatedAt: deps.now() };
    deps.writeState(state);
  }

  function requestStop(): void {
    if (stopRequested) return;
    stopRequested = true;
    for (const waiter of [...stopWaiters]) waiter();
    stopWaiters.clear();
  }

  function stopSeen(): boolean {
    if (stopRequested) return true;
    if (deps.readStopRequest()) {
      requestStop();
      return true;
    }
    return false;
  }

  // fallow-ignore-next-line complexity
  function waitForStep(
    ms: number,
    exitPromise: Promise<SupervisorWorkerExit> | null
  ): Promise<'elapsed' | 'stopped' | 'exit'> {
    if (stopSeen()) return Promise.resolve('stopped');
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value: 'elapsed' | 'stopped' | 'exit'): void => {
        if (settled) return;
        settled = true;
        stopWaiters.delete(onStop);
        resolve(value);
      };
      const onStop = (): void => finish('stopped');
      stopWaiters.add(onStop);
      void deps.sleep(ms).then((value) => finish(value === 'stopped' ? 'stopped' : 'elapsed'));
      if (exitPromise !== null) void exitPromise.then(() => finish('exit'));
    });
  }

  async function waitForExit(worker: TrackedWorker, ms: number): Promise<void> {
    if (worker.isExited()) return;
    await Promise.race([worker.exited, deps.sleep(ms)]);
  }

  // fallow-ignore-next-line complexity
  async function waitForStart(worker: TrackedWorker): Promise<SupervisorOutcome> {
    const startedAt = deps.now();
    for (;;) {
      if (stopSeen()) return { kind: 'stop' };
      if (worker.isExited()) return exitOutcome(worker);
      if (worker.pid !== null && (await deps.probeReady(worker.pid))) {
        if (stopSeen()) return { kind: 'stop' };
        if (worker.isExited()) return exitOutcome(worker);
        return { kind: 'ready' };
      }
      if (deps.now() - startedAt >= readyTimeoutMs) return { kind: 'not_ready' };
      const step = await waitForStep(TICK_MS, worker.exited);
      if (step === 'stopped') return { kind: 'stop' };
    }
  }

  // fallow-ignore-next-line complexity
  async function waitForRunning(worker: TrackedWorker): Promise<SupervisorOutcome> {
    let stableAt = deps.now() + stableRunMs;
    for (;;) {
      if (stopSeen()) return { kind: 'stop' };
      if (state.consecutiveCrashes !== 0 && deps.now() >= stableAt) {
        write({ consecutiveCrashes: 0 });
        stableAt = deps.now() + stableRunMs;
      }
      if (worker.isExited()) return exitOutcome(worker);
      const step = await waitForStep(TICK_MS, worker.exited);
      if (step === 'stopped') return { kind: 'stop' };
    }
  }

  // fallow-ignore-next-line complexity
  async function terminateNotReady(worker: TrackedWorker): Promise<void> {
    const pid = worker.pid;
    if (worker.isExited() || pid === null) return;
    deps.killWorker(pid, 'SIGTERM');
    await waitForExit(worker, NOT_READY_GRACE_MS);
    if (!worker.isExited()) deps.killWorker(pid, 'SIGKILL');
  }

  async function stopAndExit(worker: TrackedWorker): Promise<{ exitCode: 0 | 1 }> {
    const pid = worker.pid;
    if (!worker.isExited() && pid !== null) {
      deps.killWorker(pid, 'SIGTERM');
      await waitForExit(worker, STOP_WORKER_GRACE_MS);
      if (!worker.isExited()) deps.killWorker(pid, 'SIGKILL');
    }
    write({ phase: 'stopped', failure: null, workerPid: null });
    return { exitCode: 0 };
  }

  // fallow-ignore-next-line complexity
  async function run(): Promise<{ exitCode: 0 | 1 }> {
    write({});
    const unsubscribe = deps.onStopSignal(() => requestStop());
    try {
      let worker = trackWorker(deps.spawnWorker({ runId: deps.runId }));
      write({ phase: 'starting', workerPid: worker.pid });
      log(`worker started (pid ${worker.pid ?? 'unknown'})`);

      for (;;) {
        const startOutcome = await waitForStart(worker);
        if (startOutcome.kind === 'stop') return await stopAndExit(worker);
        let crashOutcome: SupervisorOutcome;
        if (startOutcome.kind === 'ready') {
          write({ phase: 'running' });
          log(`worker ready (pid ${worker.pid ?? 'unknown'})`);
          const runningOutcome = await waitForRunning(worker);
          if (runningOutcome.kind === 'stop') return await stopAndExit(worker);
          crashOutcome = runningOutcome;
        } else {
          crashOutcome = startOutcome;
          if (crashOutcome.kind === 'not_ready') {
            await terminateNotReady(worker);
            if (stopSeen()) return await stopAndExit(worker);
          }
        }
        if (stopSeen()) return await stopAndExit(worker);

        const lastFailure = describeLastFailure(crashOutcome);
        const consecutiveCrashes = state.consecutiveCrashes + 1;
        const detail = describeOutcome(crashOutcome);
        if (consecutiveCrashes > maxRestarts) {
          write({
            phase: 'failed',
            consecutiveCrashes,
            lastFailure,
            workerPid: null,
            failure: { code: 'RESTART_LIMIT_REACHED', detail },
          });
          log(`restart limit reached after ${consecutiveCrashes} crashes (${detail})`);
          return { exitCode: 1 };
        }
        write({ phase: 'waiting_restart', workerPid: null, consecutiveCrashes, lastFailure });
        const delay = Math.min(baseDelayMs * 2 ** (consecutiveCrashes - 1), maxDelayMs);
        log(`worker stopped (${detail}); restart ${consecutiveCrashes} in ${delay}ms`);
        const waited = await waitForStep(delay, null);
        if (waited === 'stopped') {
          write({ phase: 'stopped', failure: null, workerPid: null });
          return { exitCode: 0 };
        }
        worker = trackWorker(deps.spawnWorker({ runId: deps.runId }));
        write({
          phase: 'starting',
          workerPid: worker.pid,
          restartCount: state.restartCount + 1,
          lastRestartAt: deps.now(),
        });
        log(`restarted worker (pid ${worker.pid ?? 'unknown'})`);
      }
    } finally {
      unsubscribe();
    }
  }

  return { run, requestStop };
}
