/**
 * `chatroom ephemeral daemon stop` and the shared host stop core.
 *
 * Signal the workspace host daemon, wait for it to stop its poller and clean
 * up, and escalate once to SIGKILL when it does not exit. A daemon that does
 * not answer is signalled only after its identity is verified: a stale PID file
 * must never signal an unrelated process. The core never exits the process, so
 * the main daemon can call it.
 */

import {
  isFleetDaemonAlive,
  readFleetPid,
  signalFleetDaemon,
  cleanupFleetFiles,
} from '../../daemon/ephemeral/application/daemon-lifecycle.js';
import { formatError } from '../../utils/error-formatting.js';

const EXIT_TIMEOUT_MS = 15_000;
const KILL_TIMEOUT_MS = 5_000;
const EXIT_POLL_MS = 100;

/** Injected ports for the stop core. Each default reaches the real host. */
export interface FleetDaemonStopOptions {
  homeDir?: string;
  /** Backend URL for this scope. Defaults to the CLI Convex URL. */
  convexUrl?: string;
  /** PID identity check. Defaults to `isFleetDaemonAlive` for this scope. */
  isAlive?: () => boolean;
  /** Verified signal sender. Defaults to `signalFleetDaemon` for this scope. */
  signal?: (signal: NodeJS.Signals) => void;
  /** Resolves true when the daemon has exited within the timeout. */
  waitForExit?: (ms: number) => Promise<boolean>;
  /** Graceful exit budget before SIGKILL. */
  exitTimeoutMs?: number;
  /** SIGKILL budget before the stop reports a failure. */
  killTimeoutMs?: number;
  /**
   * True when another main daemon now owns this URL. Every stop step re-checks
   * it, so a successor that adopts the child mid-stop keeps its PID, socket and
   * files.
   */
  hasSuccessor?: () => boolean;
}

export interface StopFleetResult {
  wasRunning: boolean;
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

interface StopPorts {
  isAlive: () => boolean;
  signal: (signal: NodeJS.Signals) => void;
  waitForExit: (ms: number) => Promise<boolean>;
}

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
  };
}

/** Stop the workspace host daemon for one scope. */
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
  const { isAlive, signal, waitForExit } = resolvePorts(options);
  const hasSuccessor = (): boolean => options.hasSuccessor?.() ?? false;

  if (!isAlive()) {
    if (!hasSuccessor()) await cleanupFleetFiles(homeDir, convexUrl);
    return { wasRunning: false };
  }

  if (hasSuccessor()) return { wasRunning: true };
  signal('SIGTERM');
  if (await waitForExit(exitTimeoutMs)) {
    if (!hasSuccessor()) await cleanupFleetFiles(homeDir, convexUrl);
    return { wasRunning: true };
  }

  // A successor may have adopted the child while this stop waited. Do not
  // escalate a child that this process no longer owns.
  if (hasSuccessor()) return { wasRunning: true };
  // A wedged daemon can keep a pending connection open. Escalate once.
  signal('SIGKILL');
  if (await waitForExit(killTimeoutMs)) {
    if (!hasSuccessor()) await cleanupFleetFiles(homeDir, convexUrl);
    return { wasRunning: true };
  }
  throw new Error(
    `The workspace host daemon did not stop. Send SIGKILL to PID ${readFleetPid(homeDir, convexUrl)} and retry.`
  );
}

/** CLI wrapper for the manual standalone stop. */
export async function fleetDaemonStop(): Promise<void> {
  let result: StopFleetResult;
  try {
    result = await stopFleetDaemon();
  } catch (error) {
    formatError((error as Error).message, ['Run: chatroom ephemeral daemon status']);
    process.exit(1);
  }

  if (!result.wasRunning) {
    console.log('⚪ Workspace host daemon is not running');
    return;
  }

  console.log('✅ Workspace host daemon stopped');
}
