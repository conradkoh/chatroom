/**
 * Command runs — the policy for imperative `command.run` and `command.stop` requests.
 *
 * Spawns tracked child processes through a process host port, buffers output in that host, and
 * reports each run status to the backend port. Also owns the actionable-run dispatcher, the
 * force-exit kill path, and the shutdown path. `entry/` creates one dispatcher and one process host.
 */

import { getErrorMessage } from '../../../utils/convex-error.js';
import { formatTimestamp } from '../../../utils/format-timestamp.js';

/** One imperative command run to start. */
export interface CommandRunEvent {
  workingDir: string;
  commandName: string;
  script: string;
  runId: string;
}

/** Statuses one command run row can carry. */
export type CommandRunStatus = 'running' | 'stopped' | 'failed' | 'killed' | 'completed';

/** Run statuses that end a run, so a pending row for them must never spawn. */
const TERMINAL_RUN_STATUSES: ReadonlySet<string> = new Set([
  'completed',
  'failed',
  'stopped',
  'killed',
]);

/** Status update for one command run row. */
export interface UpdateRunStatusInput {
  runId: string;
  status: CommandRunStatus;
  pid?: number | undefined;
  exitCode?: number | undefined;
  terminationReason?: string | undefined;
}

/** One pending run row the daemon must spawn. */
export interface ActionablePendingRunRow {
  _id: string | { toString(): string };
  workingDir: string;
  commandName: string;
  script: string;
}

/** One running row the user asked to stop. */
export interface ActionableStopRunRow {
  _id: string | { toString(): string };
}

/** One actionable-runs snapshot from the backend. */
export interface ActionableCommandRuns {
  pendingRuns?: readonly ActionablePendingRunRow[] | undefined;
  stopRequestedRuns?: readonly ActionableStopRunRow[] | undefined;
}

/** Backend operations the command-run policy reads and writes. */
export interface CommandRunBackendPort {
  /** Marks one run row's status. */
  updateRunStatus(input: UpdateRunStatusInput): Promise<unknown>;
  /** Reads the current row of one run. */
  getRunStatus(runId: string): Promise<{ status: string } | null | undefined>;
  /** Queries the runs the daemon must act on. */
  listActionableRuns(): Promise<ActionableCommandRuns | null | undefined>;
}

/** One tracked command process. The process host owns the real child process and output store. */
export interface TrackedCommandRun {
  readonly runId: string;
  readonly commandKey: string;
  /** Pid of the child process when the spawn reported one. */
  readonly pid?: number | undefined;
  terminationIntent: 'killed' | 'stopped' | null;
  flushTimer: ReturnType<typeof setInterval>;
  softTimeoutTimer: ReturnType<typeof setTimeout> | null;
}

/** Process host port: spawns, tracks, and terminates command processes. */
export interface CommandRunProcessPort {
  has(runId: string): boolean;
  get(runId: string): TrackedCommandRun | undefined;
  getByCommand(commandKey: string): TrackedCommandRun | undefined;
  getAll(): [string, TrackedCommandRun][];
  readonly size: number;
  unregister(runId: string, commandKey: string): void;
  clear(): void;
  markPendingStop(runId: string): void;
  hasPendingStop(runId: string): boolean;
  consumePendingStop(runId: string): boolean;
  evictStalePendingStops(): void;
  /**
   * Stops a tracked run's timers, records the termination intent it should report, sends SIGTERM,
   * and escalates to SIGKILL after the grace period. Resolves when the run exits or the grace ends.
   */
  terminateRun(runId: string, intent: 'killed' | 'stopped'): Promise<void>;
  /** Clears a tracked run's timers and sends one signal to its process group. */
  signalRun(runId: string, signal: 'SIGTERM' | 'SIGKILL'): void;
  /** Spawns the command process and registers it. */
  startRun(event: CommandRunEvent, commandKey: string): Promise<TrackedCommandRun>;
  /** Clears the orphan pid registry after every run stopped. */
  clearTrackedPids(): void;
}

export interface CommandRunDeps {
  /** Machine id that scopes the command key and the run rows. */
  machineId: string;
  backend: CommandRunBackendPort;
  process: CommandRunProcessPort;
  /** True when the working directory exists; injected so the policy stays free of filesystem I/O. */
  directoryExists(workingDir: string): Promise<boolean>;
  log?: ((message: string) => void) | undefined;
  warn?: ((message: string) => void) | undefined;
  error?: ((message: string) => void) | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
}

type CommandRunLoggers = Pick<CommandRunDeps, 'log' | 'warn' | 'error'>;

function loggersOf(deps: CommandRunLoggers) {
  return {
    log: deps.log ?? console.log,
    warn: deps.warn ?? console.warn,
    error: deps.error ?? console.error,
  };
}

/** Shutdown grace before survivors get SIGKILL, and the cap on the parallel status updates. */
const SHUTDOWN_GRACE_MS = 3_000;
const SHUTDOWN_STATUS_WAIT_MS = 2_000;

function runIdOf(row: { _id: string | { toString(): string } }): string {
  return typeof row._id === 'string' ? row._id : row._id.toString();
}

function buildCommandKey(machineId: string, workingDir: string, commandName: string): string {
  return `${machineId}|${workingDir}|${commandName}`;
}

async function reportRunFailed(
  deps: CommandRunDeps,
  runId: string,
  reason: string
): Promise<void> {
  const { warn } = loggersOf(deps);
  try {
    await deps.backend.updateRunStatus({ runId, status: 'failed' });
  } catch (err) {
    warn(
      `[${formatTimestamp()}] ⚠️ Failed to report run failure (${reason}): ${getErrorMessage(err)}`
    );
  }
}

async function skipPendingStop(
  deps: CommandRunDeps,
  event: CommandRunEvent,
  runIdStr: string
): Promise<void> {
  const { log, warn } = loggersOf(deps);
  log(
    `[${formatTimestamp()}] ⏭️ Skipping command run due to pending stop: ${event.commandName} (${runIdStr})`
  );
  try {
    await deps.backend.updateRunStatus({ runId: event.runId, status: 'stopped' });
  } catch (err) {
    warn(
      `[${formatTimestamp()}] ⚠️ Failed to update status to stopped for pending-stop skip: ${getErrorMessage(err)}`
    );
  }
}

/** True when the run row is already terminal, so a spawn must be skipped. */
async function rowIsAlreadyTerminal(
  deps: CommandRunDeps,
  event: CommandRunEvent,
  runIdStr: string
): Promise<boolean> {
  const { log, warn } = loggersOf(deps);
  try {
    const currentRun = await deps.backend.getRunStatus(event.runId);
    if (currentRun && TERMINAL_RUN_STATUSES.has(currentRun.status)) {
      log(
        `[${formatTimestamp()}] ⏭️ Skipping command run — row already ${currentRun.status}: ${event.commandName} (${runIdStr})`
      );
      return true;
    }
    return false;
  } catch (err) {
    warn(`[${formatTimestamp()}] ⚠️ Failed to check run status before spawn: ${getErrorMessage(err)}`);
    return false;
  }
}

async function replacePriorRun(
  deps: CommandRunDeps,
  event: CommandRunEvent,
  commandKey: string,
  runIdStr: string
): Promise<void> {
  const { log } = loggersOf(deps);
  const priorTracked = deps.process.getByCommand(commandKey);
  if (!priorTracked) return;
  log(
    `[${formatTimestamp()}] 🔄 Replacing prior run ${priorTracked.runId} with ${runIdStr} for ${event.commandName}`
  );
  await deps.process.terminateRun(priorTracked.runId, 'killed');
  deps.process.unregister(priorTracked.runId, commandKey);
}

/**
 * Validates the working directory. Returns false after reporting the run as failed, so the caller
 * must not spawn.
 */
async function workingDirIsValid(
  deps: CommandRunDeps,
  event: CommandRunEvent
): Promise<boolean> {
  const { error } = loggersOf(deps);
  if (!event.workingDir.startsWith('/')) {
    error(
      `[${formatTimestamp()}] ❌ Rejected command: workingDir is not absolute: ${event.workingDir}`
    );
    await reportRunFailed(deps, event.runId, 'Working directory is not an absolute path');
    return false;
  }

  const dirFound = await deps.directoryExists(event.workingDir).catch(() => false);
  if (!dirFound) {
    error(`[${formatTimestamp()}] ❌ Rejected command: workingDir not found: ${event.workingDir}`);
    await reportRunFailed(deps, event.runId, 'Working directory not found');
    return false;
  }
  return true;
}

// fallow-ignore-next-line complexity
export async function runOnCommandRun(deps: CommandRunDeps, event: CommandRunEvent): Promise<void> {
  const { log, warn } = loggersOf(deps);
  const { workingDir, commandName, script, runId } = event;
  const runIdStr = runId.toString();
  const commandKey = buildCommandKey(deps.machineId, workingDir, commandName);

  if (deps.process.has(runIdStr)) {
    log(`[${formatTimestamp()}] ⚠️ Command already running: ${runIdStr}`);
    return;
  }

  if (deps.process.consumePendingStop(runIdStr)) {
    await skipPendingStop(deps, event, runIdStr);
    return;
  }

  if (await rowIsAlreadyTerminal(deps, event, runIdStr)) return;

  await replacePriorRun(deps, event, commandKey, runIdStr);

  log(`[${formatTimestamp()}] 🚀 Running command: ${commandName} → ${script}`);

  if (!(await workingDirIsValid(deps, event))) return;

  const tracked = await deps.process.startRun(event, commandKey);

  try {
    await deps.backend.updateRunStatus({ runId, status: 'running', pid: tracked.pid });
  } catch (err) {
    warn(`[${formatTimestamp()}] ⚠️ Failed to update run status to running: ${getErrorMessage(err)}`);
  }
}

export async function runOnCommandStop(
  deps: CommandRunDeps,
  event: { runId: string }
): Promise<void> {
  const { log, warn } = loggersOf(deps);
  const runIdStr = event.runId.toString();
  const tracked = deps.process.get(runIdStr);

  if (!tracked) {
    log(
      `[${formatTimestamp()}] ⚠️ No running process found for run: ${runIdStr} — marking as stopped`
    );
    deps.process.markPendingStop(runIdStr);
    await deps.backend.updateRunStatus({ runId: event.runId, status: 'stopped' });
    return;
  }

  log(`[${formatTimestamp()}] 🛑 Stopping command run: ${runIdStr}`);

  await deps.process.terminateRun(runIdStr, 'stopped');

  try {
    await deps.backend.updateRunStatus({ runId: event.runId, status: 'stopped' });
  } catch (err) {
    warn(
      `[${formatTimestamp()}] ⚠️ Failed to mark run as stopped in backend: ${getErrorMessage(err)}`
    );
  }
}

/**
 * Synchronously SIGKILL every tracked command process group.
 *
 * Used by the force-exit path (second Ctrl+C) where the caller cannot await the graceful
 * SIGTERM→grace→SIGKILL sequence. Best-effort and never throws.
 */
export function forceKillAllCommands(process: CommandRunProcessPort): void {
  for (const [runId] of process.getAll()) {
    process.signalRun(runId, 'SIGKILL');
  }
}

/** Stops every tracked command process and reports each one as killed on shutdown. */
export async function shutdownAllCommands(deps: CommandRunDeps): Promise<void> {
  const { process, backend } = deps;
  if (process.size === 0) return;

  const { log, warn } = loggersOf(deps);
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  log(`[${formatTimestamp()}] Shutting down ${process.size} running command(s)...`);

  const runIds = process.getAll().map(([runId]) => runId);

  // Phase 1 — send SIGTERM first.
  for (const runId of runIds) {
    process.signalRun(runId, 'SIGTERM');
  }

  // Phase 2 — best-effort backend status updates in parallel.
  const statusUpdates = Promise.allSettled(
    runIds.map((runId) =>
      backend
        .updateRunStatus({
          runId,
          status: 'killed',
          terminationReason: 'daemon-shutdown',
        })
        .catch((err: unknown) => {
          warn(
            `[${formatTimestamp()}] ⚠️ Failed to mark run as killed on shutdown: ${getErrorMessage(err)}`
          );
        })
    )
  );

  // Phase 3 — grace period, then SIGKILL survivors.
  await sleep(SHUTDOWN_GRACE_MS);

  for (const runId of runIds) {
    if (process.has(runId)) {
      process.signalRun(runId, 'SIGKILL');
    }
  }

  process.clear();
  process.clearTrackedPids();

  // Cap the network wait.
  await Promise.race([statusUpdates, sleep(SHUTDOWN_STATUS_WAIT_MS)]);

  log(`[${formatTimestamp()}] All commands stopped`);
}

/** Actionable-run dispatcher for one daemon session. Holds its own dispatch dedup sets. */
export interface CommandRunDispatcher {
  /** Processes one actionable-runs snapshot and dispatches unseen pending and stop requests. */
  processActionableRuns(result: ActionableCommandRuns | null | undefined): void;
  /** Queries the backend and processes the actionable-runs snapshot. */
  drainActionableRuns(): Promise<void>;
  /** Drops the dispatch dedup sets. */
  reset(): void;
}

export function createCommandRunDispatcher(deps: CommandRunDeps): CommandRunDispatcher {
  const { log, warn } = loggersOf(deps);
  const dispatchedPending = new Set<string>();
  const dispatchedStop = new Set<string>();

  const dispatchPendingRun = (run: ActionablePendingRunRow): void => {
    const id = runIdOf(run);
    if (dispatchedPending.has(id)) return;
    dispatchedPending.add(id);
    log(`[${formatTimestamp()}] ⚡ Imperative command.run: ${run.commandName} (${id})`);
    void runOnCommandRun(deps, {
      workingDir: run.workingDir,
      commandName: run.commandName,
      script: run.script,
      runId: id,
    }).catch((error: unknown) => {
      warn(
        `[${formatTimestamp()}] ⚠️ Imperative command.run failed: ${getErrorMessage(error)}`
      );
    });
  };

  const dispatchStopRequest = (run: ActionableStopRunRow): void => {
    const id = runIdOf(run);
    if (dispatchedStop.has(id)) return;
    dispatchedStop.add(id);
    log(`[${formatTimestamp()}] ⚡ Imperative command.stop: (${id})`);
    void runOnCommandStop(deps, { runId: id }).catch((error: unknown) => {
      warn(
        `[${formatTimestamp()}] ⚠️ Imperative command.stop failed: ${getErrorMessage(error)}`
      );
    });
  };

  return {
    processActionableRuns(result) {
      if (!result) return;
      for (const run of result.pendingRuns ?? []) {
        dispatchPendingRun(run);
      }
      for (const run of result.stopRequestedRuns ?? []) {
        dispatchStopRequest(run);
      }
    },
    async drainActionableRuns() {
      const result = await deps.backend.listActionableRuns();
      this.processActionableRuns(result);
    },
    reset() {
      dispatchedPending.clear();
      dispatchedStop.clear();
    },
  };
}
