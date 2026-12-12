/**
 * `chatroom ephemeral daemon stop` and the shared fleet stop core.
 *
 * Ask the daemon to stop every scoped ephemeral machine, rewrite each record
 * as `stopped`, unlink the socket and exit. A daemon that does not answer is
 * signalled, but only after its identity is verified: a stale PID file must
 * never signal an unrelated process. A wedged daemon is escalated to SIGKILL,
 * and the stopped count is reported on every path. The core never exits the
 * process, so the main daemon and the machine daemon stop can call it.
 */

import { rmSync } from 'node:fs';

import { stopAllAndMarkStopped } from '../../daemon/ephemeral/application/daemon-lifecycle.js';
import { connectFleet } from '../../daemon/ephemeral/client/fleet-channel-client.js';
import {
  isFleetDaemonAlive,
  readFleetPid,
  signalFleetDaemon,
} from '../../daemon/ephemeral/liveness.js';
import { pidPath, socketPath } from '../../daemon/ephemeral/paths.js';
import { createDockerodeRuntime } from '../../daemon/ephemeral/runtime/dockerode-runtime.js';
import { FleetCauseError } from '../../daemon/ephemeral/runtime/errors.js';
import type { ContainerRuntime } from '../../daemon/ephemeral/runtime/runtime-port.js';
import { readFleetState } from '../../daemon/ephemeral/state/state-store.js';
import { formatError } from '../../utils/error-formatting.js';

const EXIT_TIMEOUT_MS = 15_000;
const KILL_TIMEOUT_MS = 5_000;
const EXIT_POLL_MS = 100;

/** Injected ports for the stop core. Each default reaches the real host. */
export interface FleetDaemonStopOptions {
  homeDir?: string;
  /** Backend URL for this fleet. Defaults to the CLI Convex URL. */
  convexUrl?: string;
  /** Docker adapter for the local stop after a hard kill. */
  runtime?: ContainerRuntime;
  /** PID identity check. Defaults to `isFleetDaemonAlive` for this scope. */
  isAlive?: () => boolean;
  /** Verified signal sender. Defaults to `signalFleetDaemon` for this scope. */
  signal?: (signal: NodeJS.Signals) => void;
  /** Resolves true when the daemon has exited within the timeout. */
  waitForExit?: (ms: number) => Promise<boolean>;
  /** Ask the channel to shut down. Resolves null when the channel is silent. */
  shutdown?: () => Promise<number | null>;
  /** Graceful exit budget before SIGKILL. */
  exitTimeoutMs?: number;
  /** SIGKILL budget before the stop reports a failure. */
  killTimeoutMs?: number;
  /**
   * True when another main daemon now owns this URL. Every stop step re-checks
   * it, so a successor that adopts the child mid-stop keeps its PID, socket and
   * machines.
   */
  hasSuccessor?: () => boolean;
}

export interface StopFleetResult {
  wasRunning: boolean;
  stopped: number;
}

/**
 * Stop count from the three paths.
 *
 * The channel answer wins. After a hard kill, `stoppedAfter` is the count from
 * the local stop pass. Otherwise it is the recorded stopped count after the
 * daemon exits, and the difference is the count this command stopped.
 */
// fallow-ignore-next-line unused-export
export function deriveStoppedCount(
  channelStopped: number | null,
  stoppedBefore: number,
  stoppedAfter: number,
  escalatedToKill: boolean
): number {
  if (channelStopped !== null) return channelStopped;
  if (escalatedToKill) return Math.max(0, stoppedAfter);
  return Math.max(0, stoppedAfter - stoppedBefore);
}

async function waitForDaemonExit(
  ms: number,
  homeDir?: string,
  convexUrl?: string
): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (!isFleetDaemonAlive(homeDir, convexUrl)) return true;
    await new Promise((resolve) => setTimeout(resolve, EXIT_POLL_MS));
  }
  return !isFleetDaemonAlive(homeDir, convexUrl);
}

async function recordedStoppedCount(homeDir?: string, convexUrl?: string): Promise<number> {
  const { state } = await readFleetState(homeDir, convexUrl);
  return Object.values(state.machines).filter((record) => record.recordedState === 'stopped')
    .length;
}

async function shutdownThroughChannel(
  homeDir?: string,
  convexUrl?: string
): Promise<number | null> {
  try {
    const client = await connectFleet({
      requireRunning: true,
      timeoutMs: 2000,
      homeDir,
      convexUrl,
    });
    return (await client.shutdown()).stopped;
  } catch {
    return null;
  }
}

/** Stop this scope's machines from the host after a hard kill. */
async function stopContainersLocally(
  runtime: ContainerRuntime,
  homeDir?: string,
  convexUrl?: string
): Promise<number> {
  const warn = (message: string): void => {
    console.error(`⚠️  ${message}`);
  };
  try {
    const { state } = await readFleetState(homeDir, convexUrl);
    return await stopAllAndMarkStopped({
      runtime,
      ...(homeDir === undefined ? {} : { homeDir }),
      ...(convexUrl === undefined ? {} : { convexUrl }),
      fleetId: state.fleetId,
      warn,
    });
  } catch (error) {
    console.error(`⚠️  Could not stop every ephemeral machine: ${(error as Error).message}`);
    return 0;
  }
}

function cleanupFiles(homeDir?: string, convexUrl?: string): void {
  rmSync(pidPath(homeDir, convexUrl), { force: true });
  rmSync(socketPath(homeDir, convexUrl), { force: true });
}

interface StopPorts {
  isAlive: () => boolean;
  signal: (signal: NodeJS.Signals) => void;
  waitForExit: (ms: number) => Promise<boolean>;
  shutdown: () => Promise<number | null>;
}

// fallow-ignore-next-line complexity
function resolvePorts(options: FleetDaemonStopOptions): StopPorts {
  const { homeDir, convexUrl } = options;
  return {
    isAlive: options.isAlive ?? (() => isFleetDaemonAlive(homeDir, convexUrl)),
    signal:
      options.signal ??
      ((signal: NodeJS.Signals) => {
        signalFleetDaemon(signal, homeDir, convexUrl);
      }),
    waitForExit: options.waitForExit ?? ((ms: number) => waitForDaemonExit(ms, homeDir, convexUrl)),
    shutdown: options.shutdown ?? (() => shutdownThroughChannel(homeDir, convexUrl)),
  };
}

/** Read the fallback count after the daemon is gone. */
async function countAfterShutdown(
  channelStopped: number | null,
  escalatedToKill: boolean,
  runtime: ContainerRuntime | undefined,
  homeDir: string | undefined,
  convexUrl: string | undefined
): Promise<number> {
  if (channelStopped !== null) return channelStopped;
  if (escalatedToKill) {
    return stopContainersLocally(runtime ?? createDockerodeRuntime(), homeDir, convexUrl);
  }
  return recordedStoppedCount(homeDir, convexUrl);
}

/** Wait for the daemon, escalate once, and report whether SIGKILL was needed. */
// fallow-ignore-next-line complexity
async function waitForShutdown(
  signal: (signal: NodeJS.Signals) => void,
  waitForExit: (ms: number) => Promise<boolean>,
  pid: () => number | null,
  exitTimeoutMs: number,
  killTimeoutMs: number,
  hasSuccessor: () => boolean
): Promise<'exited' | 'killed' | 'skipped'> {
  if (hasSuccessor()) return 'skipped';
  if (await waitForExit(exitTimeoutMs)) return 'exited';
  // A successor may have adopted the child while this stop waited. Do not
  // escalate a child that this process no longer owns.
  if (hasSuccessor()) return 'skipped';
  // A wedged daemon can keep an idle connection open. Escalate once.
  signal('SIGKILL');
  if (await waitForExit(killTimeoutMs)) return 'killed';
  throw new FleetCauseError('daemon-not-running', 'The fleet daemon did not stop.', [
    `Send SIGKILL to PID ${pid()} and retry.`,
    'Run: chatroom ephemeral daemon status',
  ]);
}

/** Stop the fleet daemon for one scope and report how many machines it stopped. */
// fallow-ignore-next-line complexity
export async function stopFleetDaemon(
  options: FleetDaemonStopOptions = {}
): Promise<StopFleetResult> {
  const {
    homeDir,
    convexUrl,
    exitTimeoutMs = EXIT_TIMEOUT_MS,
    killTimeoutMs = KILL_TIMEOUT_MS,
  } = options;
  const { isAlive, signal, waitForExit, shutdown } = resolvePorts(options);
  const hasSuccessor = (): boolean => options.hasSuccessor?.() ?? false;

  if (!isAlive()) {
    // A successor may own the files even when this scope's daemon is gone.
    if (!hasSuccessor()) cleanupFiles(homeDir, convexUrl);
    return { wasRunning: false, stopped: 0 };
  }

  const stoppedBefore = await recordedStoppedCount(homeDir, convexUrl);
  // Check immediately before the shutdown request. The fleet child may already
  // belong to a successor.
  if (hasSuccessor()) return { wasRunning: true, stopped: 0 };
  const channelStopped = await shutdown();
  // A successor may have appeared while the channel request was in flight.
  if (hasSuccessor()) return { wasRunning: true, stopped: 0 };
  if (channelStopped === null) signal('SIGTERM');

  const escalatedToKill = await waitForShutdown(
    signal,
    waitForExit,
    () => readFleetPid(homeDir, convexUrl),
    exitTimeoutMs,
    killTimeoutMs,
    hasSuccessor
  );
  if (escalatedToKill === 'skipped') return { wasRunning: true, stopped: 0 };

  const stoppedAfter = await countAfterShutdown(
    channelStopped,
    escalatedToKill === 'killed',
    options.runtime,
    homeDir,
    convexUrl
  );

  const stopped = deriveStoppedCount(
    channelStopped,
    stoppedBefore,
    stoppedAfter,
    escalatedToKill === 'killed'
  );

  // The child is gone. Leave the successor's PID and socket files in place.
  if (hasSuccessor()) return { wasRunning: true, stopped };

  cleanupFiles(homeDir, convexUrl);
  return { wasRunning: true, stopped };
}

/** CLI wrapper for the manual standalone stop. */
export async function fleetDaemonStop(): Promise<void> {
  let result: StopFleetResult;
  try {
    result = await stopFleetDaemon();
  } catch (error) {
    const hints =
      error instanceof FleetCauseError ? error.hints : ['Run: chatroom ephemeral daemon status'];
    formatError((error as Error).message, hints);
    process.exit(1);
  }

  if (!result.wasRunning) {
    console.log('⚪ Fleet daemon is not running');
    return;
  }

  console.log(`✅ Fleet daemon stopped (${result.stopped} machines stopped)`);
}
