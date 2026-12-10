/**
 * `chatroom ephemeral daemon stop`.
 *
 * Ask the daemon to stop every fleet container, rewrite each record as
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
import { readFleetState } from '../../daemon/ephemeral/state/state-store.js';
import { formatError } from '../../utils/error-formatting.js';

const EXIT_TIMEOUT_MS = 15_000;
const KILL_TIMEOUT_MS = 5_000;
const EXIT_POLL_MS = 100;

async function waitForExit(ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (!isFleetDaemonAlive()) return true;
    await new Promise((resolve) => setTimeout(resolve, EXIT_POLL_MS));
  }
  return !isFleetDaemonAlive();
}

async function recordedStoppedCount(): Promise<number> {
  const { state } = await readFleetState();
  return Object.values(state.containers).filter((record) => record.recordedState === 'stopped')
    .length;
}

/** Stop containers from the host after a hard kill, so R1 still holds. */
async function stopContainersLocally(): Promise<number> {
  const warn = (message: string): void => {
    console.error(`⚠️  ${message}`);
  };
  try {
    return await stopAllAndMarkStopped({ runtime: createDockerodeRuntime(), warn });
  } catch (error) {
    console.error(`⚠️  Could not stop every fleet container: ${(error as Error).message}`);
    return 0;
  }
}

function cleanupFiles(): void {
  rmSync(pidPath(), { force: true });
  rmSync(socketPath(), { force: true });
}

// fallow-ignore-next-line complexity
export async function fleetDaemonStop(): Promise<void> {
  if (!isFleetDaemonAlive()) {
    cleanupFiles();
    console.log('⚪ Fleet daemon is not running');
    return;
  }

  const stoppedBefore = await recordedStoppedCount();
  let channelStopped: number | null = null;
  try {
    const client = await connectFleet({ requireRunning: true, timeoutMs: 2000 });
    channelStopped = (await client.shutdown()).stopped;
  } catch {
    // The channel did not answer. Fall back to a verified signal.
  }

  if (channelStopped === null) signalFleetDaemon('SIGTERM');

  let escalatedToKill = false;
  if (!(await waitForExit(EXIT_TIMEOUT_MS))) {
    // A wedged daemon can keep an idle connection open. Escalate once.
    signalFleetDaemon('SIGKILL');
    escalatedToKill = true;
    if (!(await waitForExit(KILL_TIMEOUT_MS))) {
      formatError('The fleet daemon did not stop.', [
        `Send SIGKILL to PID ${readFleetPid()} and retry.`,
        'Run: chatroom ephemeral daemon status',
      ]);
      process.exit(1);
    }
  }

  const stopped =
    channelStopped ??
    (escalatedToKill
      ? await stopContainersLocally()
      : Math.max(0, (await recordedStoppedCount()) - stoppedBefore));

  cleanupFiles();
  console.log(`✅ Fleet daemon stopped (${stopped} containers stopped)`);
}
