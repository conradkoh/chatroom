/**
 * `chatroom ephemeral daemon stop`.
 *
 * Ask the daemon to stop every ephemeral machine, rewrite each record as
 * `stopped`, unlink the socket and exit. A daemon that does not answer is
 * signalled, but only after its identity is verified: a stale PID file must
 * never signal an unrelated process. A wedged daemon is escalated to SIGKILL,
 * and the stopped count is reported on every path.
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
import type { ContainerRuntime } from '../../daemon/ephemeral/runtime/runtime-port.js';
import { readFleetState } from '../../daemon/ephemeral/state/state-store.js';
import { formatError } from '../../utils/error-formatting.js';

const EXIT_TIMEOUT_MS = 15_000;
const KILL_TIMEOUT_MS = 5_000;
const EXIT_POLL_MS = 100;

/** Injected ports for the stop command. Each default reaches the real host. */
export interface FleetDaemonStopOptions {
  homeDir?: string;
  /** Docker adapter for the local stop after a hard kill. */
  runtime?: ContainerRuntime;
  /** PID identity check. Defaults to `isFleetDaemonAlive`. */
  isAlive?: (homeDir?: string) => boolean;
  /** Verified signal sender. Defaults to `signalFleetDaemon`. */
  signal?: (signal: NodeJS.Signals) => void;
  /** Resolves true when the daemon has exited within the timeout. */
  waitForExit?: (ms: number) => Promise<boolean>;
  /** Ask the channel to shut down. Resolves null when the channel is silent. */
  shutdown?: () => Promise<number | null>;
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

async function waitForDaemonExit(ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (!isFleetDaemonAlive()) return true;
    await new Promise((resolve) => setTimeout(resolve, EXIT_POLL_MS));
  }
  return !isFleetDaemonAlive();
}

async function recordedStoppedCount(homeDir?: string): Promise<number> {
  const { state } = await readFleetState(homeDir);
  return Object.values(state.machines).filter((record) => record.recordedState === 'stopped')
    .length;
}

async function shutdownThroughChannel(homeDir?: string): Promise<number | null> {
  try {
    const client = await connectFleet({ requireRunning: true, timeoutMs: 2000, homeDir });
    return (await client.shutdown()).stopped;
  } catch {
    return null;
  }
}

/** Stop machines from the host after a hard kill, so R1 still holds. */
async function stopContainersLocally(runtime: ContainerRuntime): Promise<number> {
  const warn = (message: string): void => {
    console.error(`⚠️  ${message}`);
  };
  try {
    return await stopAllAndMarkStopped({ runtime, warn });
  } catch (error) {
    console.error(`⚠️  Could not stop every ephemeral machine: ${(error as Error).message}`);
    return 0;
  }
}

function cleanupFiles(homeDir?: string): void {
  rmSync(pidPath(homeDir), { force: true });
  rmSync(socketPath(homeDir), { force: true });
}

interface StopPorts {
  isAlive: (homeDir?: string) => boolean;
  signal: (signal: NodeJS.Signals) => void;
  waitForExit: (ms: number) => Promise<boolean>;
  shutdown: () => Promise<number | null>;
}

function resolvePorts(options: FleetDaemonStopOptions): StopPorts {
  const {
    isAlive = isFleetDaemonAlive,
    signal = signalFleetDaemon,
    waitForExit = waitForDaemonExit,
    shutdown,
  } = options;
  return {
    isAlive,
    signal,
    waitForExit,
    shutdown: shutdown ?? (() => shutdownThroughChannel(options.homeDir)),
  };
}

/** Read the fallback count after the daemon is gone. */
async function countAfterShutdown(
  channelStopped: number | null,
  escalatedToKill: boolean,
  runtime: ContainerRuntime | undefined,
  homeDir: string | undefined
): Promise<number> {
  if (channelStopped !== null) return channelStopped;
  if (escalatedToKill) return stopContainersLocally(runtime ?? createDockerodeRuntime());
  return recordedStoppedCount(homeDir);
}

/** Wait for the daemon, escalate once, and report whether SIGKILL was needed. */
async function waitForShutdown(
  signal: (signal: NodeJS.Signals) => void,
  waitForExit: (ms: number) => Promise<boolean>,
  pid: () => number | null
): Promise<boolean> {
  if (await waitForExit(EXIT_TIMEOUT_MS)) return false;
  // A wedged daemon can keep an idle connection open. Escalate once.
  signal('SIGKILL');
  if (await waitForExit(KILL_TIMEOUT_MS)) return true;
  formatError('The fleet daemon did not stop.', [
    `Send SIGKILL to PID ${pid()} and retry.`,
    'Run: chatroom ephemeral daemon status',
  ]);
  process.exit(1);
}

/** Stop the fleet daemon and report how many ephemeral machines it stopped. */
export async function fleetDaemonStop(options: FleetDaemonStopOptions = {}): Promise<void> {
  const { homeDir } = options;
  const { isAlive, signal, waitForExit, shutdown } = resolvePorts(options);

  if (!isAlive(homeDir)) {
    cleanupFiles(homeDir);
    console.log('⚪ Fleet daemon is not running');
    return;
  }

  const stoppedBefore = await recordedStoppedCount(homeDir);
  const channelStopped = await shutdown();
  if (channelStopped === null) signal('SIGTERM');

  const escalatedToKill = await waitForShutdown(signal, waitForExit, () => readFleetPid(homeDir));
  const stoppedAfter = await countAfterShutdown(
    channelStopped,
    escalatedToKill,
    options.runtime,
    homeDir
  );

  const stopped = deriveStoppedCount(channelStopped, stoppedBefore, stoppedAfter, escalatedToKill);

  cleanupFiles(homeDir);
  console.log(`✅ Fleet daemon stopped (${stopped} machines stopped)`);
}
