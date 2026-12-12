/**
 * Main-daemon ownership of its fleet daemon.
 *
 * One main daemon owns exactly one fleet daemon, for its own Convex URL. The
 * first start runs immediately; later attempts run on a timer. A live child is
 * adopted, a child from another CLI version is replaced, and a crashed child
 * is restarted with backoff. The timer is `unref()`ed, so supervision never
 * keeps the main daemon alive. `stop()` clears the timer first, then stops the
 * scoped fleet daemon within a bounded budget.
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

export interface FleetOwnershipOptions {
  /** The backend URL of the main daemon. The fleet child inherits it. */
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
}

export interface FleetOwnership {
  /** Run the first attempt, then schedule the next one. */
  start(): Promise<void>;
  /** Clear the timer and stop the owned fleet daemon once. */
  stop(): Promise<StopFleetResult | null>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createFleetOwnership(options: FleetOwnershipOptions): FleetOwnership {
  const baseInterval = options.intervalMs ?? FLEET_SUPERVISION_INTERVAL_MS;
  const startDaemon = options.start ?? startFleetDaemon;
  const stopDaemon = options.stop ?? stopFleetDaemon;

  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<void> | null = null;
  let interval = baseInterval;
  let stopped = false;

  const clearTimer = (): void => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  };

  const schedule = (delayMs: number): void => {
    if (stopped) return;
    timer = setTimeout(() => {
      timer = null;
      void runAttempt();
    }, delayMs);
    timer.unref?.();
  };

  const backOff = (): void => {
    interval = Math.min(interval * 2, FLEET_SUPERVISION_MAX_INTERVAL_MS);
  };

  const attempt = async (): Promise<void> => {
    try {
      const result = await startDaemon({
        ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
        convexUrl: options.convexUrl,
        stop: stopDaemon,
      });
      if (result.status === 'not-ready') {
        options.warn(`The fleet daemon did not become ready. See ${result.log}.`);
        backOff();
      } else {
        interval = baseInterval;
      }
    } catch (error) {
      options.warn(`The fleet daemon did not start: ${messageOf(error)}`);
      backOff();
    }
    schedule(interval);
  };

  const runAttempt = (): Promise<void> => {
    if (inFlight !== null) return inFlight;
    inFlight = attempt().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };

  return {
    async start(): Promise<void> {
      stopped = false;
      await runAttempt();
    },
    // fallow-ignore-next-line complexity
    async stop(): Promise<StopFleetResult | null> {
      if (stopped) return null;
      stopped = true;
      clearTimer();
      // One attempt may be in flight. Let it settle so two starts cannot race.
      if (inFlight !== null) await inFlight.catch(() => undefined);
      try {
        return await stopDaemon({
          ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
          convexUrl: options.convexUrl,
          exitTimeoutMs: FLEET_STOP_EXIT_TIMEOUT_MS,
          killTimeoutMs: FLEET_STOP_KILL_TIMEOUT_MS,
        });
      } catch (error) {
        options.warn(`The fleet daemon did not stop: ${messageOf(error)}`);
        return null;
      }
    },
  };
}
