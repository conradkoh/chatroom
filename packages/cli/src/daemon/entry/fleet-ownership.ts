/**
 * Main-daemon ownership of its workspace host daemon.
 *
 * One main daemon owns exactly one workspace host daemon, for its own Convex
 * URL. The first start runs immediately; later attempts run on a timer. A live
 * child is adopted, a child from another CLI version is replaced, and a
 * crashed child is restarted with backoff. The timer is `unref()`ed, so
 * supervision never keeps the main daemon alive. `stop()` clears the timer
 * first, then stops the scoped workspace host daemon within a bounded budget.
 *
 * The main daemon releases its PID lock inside its shutdown, before this
 * module stops the child. A same-URL main daemon can therefore acquire the lock
 * and adopt the child in that window. `stop()` asks `hasNewOwner` first and
 * leaves the child alone when a successor owns it.
 */

import type {
  FleetStartResult,
  StartFleetDaemonOptions,
} from '../../commands/ephemeral/daemon-start.js';
import { startFleetDaemon } from '../../commands/ephemeral/daemon-start.js';
import type {
  FleetDaemonStopOptions,
  StopFleetResult,
} from '../../commands/ephemeral/daemon-stop.js';
import { stopFleetDaemon } from '../../commands/ephemeral/daemon-stop.js';

// fallow-ignore-next-line unused-export
export const FLEET_SUPERVISION_INTERVAL_MS = 30_000;
// fallow-ignore-next-line unused-export
export const FLEET_SUPERVISION_MAX_INTERVAL_MS = 300_000;
// fallow-ignore-next-line unused-export
export const FLEET_STOP_EXIT_TIMEOUT_MS = 10_000;
// fallow-ignore-next-line unused-export
export const FLEET_STOP_KILL_TIMEOUT_MS = 3_000;
/**
 * Longest `stop()` waits for an in-flight start attempt before it stops the
 * child anyway. An attempt that has not settled by then cannot win the race.
 */
// fallow-ignore-next-line unused-export
export const FLEET_STOP_IN_FLIGHT_TIMEOUT_MS = 3_000;
/** Total budget for one `stop()`: the in-flight wait, then the stop itself. */
// fallow-ignore-next-line unused-export
export const FLEET_STOP_BUDGET_MS = FLEET_STOP_EXIT_TIMEOUT_MS + FLEET_STOP_KILL_TIMEOUT_MS;

export interface FleetOwnershipOptions {
  /** The backend URL of the main daemon. The workspace host child inherits it. */
  convexUrl: string;
  homeDir?: string;
  /** One diagnostic line per failed attempt. */
  warn: (message: string) => void;
  /** Start port. Defaults to `startFleetDaemon`. */
  start?: (options: StartFleetDaemonOptions) => Promise<FleetStartResult>;
  /** Stop port. Defaults to `stopFleetDaemon`. */
  stop?: (options: FleetDaemonStopOptions) => Promise<StopFleetResult>;
  /** First supervision interval. Defaults to 30 seconds. */
  intervalMs?: number;
  /** Longest `stop()` waits for an in-flight start attempt. Defaults to 3 seconds. */
  stopInFlightTimeoutMs?: number;
  /**
   * True when another main daemon now owns this URL's PID lock. `stop()` then
   * leaves the workspace host child for that daemon. Defaults to "no successor".
   */
  hasNewOwner?: () => boolean;
}

export interface FleetOwnership {
  /** Run the first attempt, then schedule the next one. */
  start(): Promise<void>;
  /** Clear the timer and stop the owned workspace host daemon once. */
  stop(): Promise<StopFleetResult | null>;
}

/** Mutable supervision state. One object keeps the helpers small and pure enough. */
interface SupervisorState {
  timer: ReturnType<typeof setTimeout> | null;
  inFlight: Promise<void> | null;
  /** Delay before the next attempt. Doubles on failure, resets on success. */
  interval: number;
  /** Delay after a successful attempt. */
  baseInterval: number;
  stopped: boolean;
}

interface SupervisorPorts {
  start(options: StartFleetDaemonOptions): Promise<FleetStartResult>;
  stop(options: FleetDaemonStopOptions): Promise<StopFleetResult>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The scope every port call must carry. */
function scopeOf(options: FleetOwnershipOptions): {
  convexUrl: string;
  homeDir?: string;
} {
  return {
    convexUrl: options.convexUrl,
    ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
  };
}

function backOff(state: SupervisorState): void {
  state.interval = Math.min(state.interval * 2, FLEET_SUPERVISION_MAX_INTERVAL_MS);
}

function clearTimer(state: SupervisorState): void {
  if (state.timer === null) return;
  clearTimeout(state.timer);
  state.timer = null;
}

/**
 * Resolves when `promise` settles or after `ms`, whichever comes first. The
 * timer is `unref()`ed, so this wait never keeps the process alive.
 */
async function settleWithin(promise: Promise<unknown>, ms: number): Promise<void> {
  await Promise.race([
    promise.then(
      () => undefined,
      () => undefined
    ),
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      timer.unref?.();
    }),
  ]);
}

/** Run one attempt now or after the current delay. */
function schedule(state: SupervisorState, runAttempt: () => void, delayMs: number): void {
  if (state.stopped) return;
  state.timer = setTimeout(() => {
    state.timer = null;
    runAttempt();
  }, delayMs);
  state.timer.unref?.();
}

/** One start or adopt attempt. Never throws; one warning per failure. */
async function runStartAttempt(
  state: SupervisorState,
  options: FleetOwnershipOptions,
  ports: SupervisorPorts,
  runAttempt: () => void
): Promise<void> {
  try {
    const result = await ports.start(scopeOf(options));
    if (result.status === 'not-ready') {
      options.warn(`The workspace host daemon did not become ready. See ${result.log}.`);
      backOff(state);
    } else {
      state.interval = state.baseInterval;
    }
  } catch (error) {
    options.warn(`The workspace host daemon did not start: ${messageOf(error)}`);
    backOff(state);
  }
  schedule(state, runAttempt, state.interval);
}

/** Stop once, after any in-flight attempt settles. Never throws. */
// fallow-ignore-next-line complexity
async function stopOwnedFleet(
  state: SupervisorState,
  options: FleetOwnershipOptions,
  ports: SupervisorPorts
): Promise<StopFleetResult | null> {
  if (state.stopped) return null;
  state.stopped = true;
  clearTimer(state);
  const deadlineAt = Date.now() + FLEET_STOP_BUDGET_MS;
  // One attempt may be in flight. Let it settle so two starts cannot race, but
  // not past its slice of the budget: the child must still stop.
  if (state.inFlight !== null) {
    const inFlightMs = options.stopInFlightTimeoutMs ?? FLEET_STOP_IN_FLIGHT_TIMEOUT_MS;
    await settleWithin(state.inFlight, inFlightMs);
  }
  const hasNewOwner = options.hasNewOwner ?? ((): boolean => false);
  // The successor adopted the child and now supervises it. Stopping it here
  // would stop a workspace host this process no longer owns.
  if (hasNewOwner()) {
    options.warn('A new main daemon owns this backend; leaving its workspace host daemon running.');
    return null;
  }
  // The in-flight wait spent part of the budget. Reserve the kill slice, so
  // the SIGKILL escalation still has time to run.
  const gracefulMs = Math.max(0, deadlineAt - Date.now() - FLEET_STOP_KILL_TIMEOUT_MS);
  try {
    // The stop core re-checks this predicate before the shutdown request, before
    // each signal and before file cleanup, because a successor can appear in any
    // of those windows.
    return await ports.stop({
      ...scopeOf(options),
      exitTimeoutMs: Math.min(FLEET_STOP_EXIT_TIMEOUT_MS, gracefulMs),
      killTimeoutMs: FLEET_STOP_KILL_TIMEOUT_MS,
      hasSuccessor: hasNewOwner,
    });
  } catch (error) {
    options.warn(`The workspace host daemon did not stop: ${messageOf(error)}`);
    return null;
  }
}

export function createFleetOwnership(options: FleetOwnershipOptions): FleetOwnership {
  const baseInterval = options.intervalMs ?? FLEET_SUPERVISION_INTERVAL_MS;
  const ports: SupervisorPorts = {
    start: options.start ?? startFleetDaemon,
    stop: options.stop ?? stopFleetDaemon,
  };
  const state: SupervisorState = {
    timer: null,
    inFlight: null,
    interval: baseInterval,
    baseInterval,
    stopped: false,
  };

  const runAttempt = (): Promise<void> => {
    if (state.inFlight !== null) return state.inFlight;
    state.inFlight = runStartAttempt(state, options, ports, () => runAttempt()).finally(() => {
      state.inFlight = null;
    });
    return state.inFlight;
  };

  return {
    async start(): Promise<void> {
      state.stopped = false;
      await runAttempt();
    },
    stop: () => stopOwnedFleet(state, options, ports),
  };
}
