/**
 * `chatroom ephemeral daemon stop`.
 *
 * Ask the daemon to stop every fleet container, rewrite each record as
 * `stopped`, unlink the socket and exit. A daemon that does not answer is
 * signalled, and the PID and socket files are cleaned up.
 */

import { rmSync } from 'node:fs';

import { connectFleet } from '../../daemon/ephemeral/client/fleet-channel-client.js';
import {
  isFleetDaemonAlive,
  isProcessRunning,
  readFleetPid,
} from '../../daemon/ephemeral/liveness.js';
import { pidPath, socketPath } from '../../daemon/ephemeral/paths.js';
import { formatError } from '../../utils/error-formatting.js';

const EXIT_TIMEOUT_MS = 15_000;
const EXIT_POLL_MS = 100;

async function waitForExit(pid: number | null, ms: number): Promise<boolean> {
  if (pid === null) return true;
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (!isProcessRunning(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, EXIT_POLL_MS));
  }
  return !isProcessRunning(pid);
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

  const pid = readFleetPid();
  try {
    const client = await connectFleet({ requireRunning: true, timeoutMs: 2000 });
    const result = await client.shutdown();
    if (!(await waitForExit(pid, EXIT_TIMEOUT_MS))) {
      if (pid !== null) process.kill(pid, 'SIGTERM');
      await waitForExit(pid, EXIT_TIMEOUT_MS);
    }
    cleanupFiles();
    console.log(`✅ Fleet daemon stopped (${result.stopped} containers stopped)`);
    return;
  } catch {
    // The channel did not answer. Fall back to a signal, which runs the same
    // clean shutdown handler inside the daemon.
  }

  if (pid !== null) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // Already gone.
    }
  }
  const exited = await waitForExit(pid, EXIT_TIMEOUT_MS);
  cleanupFiles();
  if (!exited && isFleetDaemonAlive()) {
    formatError('The fleet daemon did not stop.', [
      `Send SIGTERM to PID ${pid} and retry.`,
      'Run: chatroom ephemeral daemon status',
    ]);
    process.exit(1);
  }
  console.log('✅ Fleet daemon stopped');
}
