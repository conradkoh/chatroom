/**
 * `chatroom ephemeral daemon status`.
 *
 * Prints running or not running, the backend URL, the PID, the channel
 * address, the scoped state directory and the ephemeral machine count.
 * `--require-running` is the only condition that exits 1.
 */

import { connectFleet } from '../../daemon/ephemeral/client/fleet-channel-client.js';
import { isFleetDaemonAlive, readFleetPid } from '../../daemon/ephemeral/liveness.js';
import { fleetDir, socketPath } from '../../daemon/ephemeral/paths.js';
import { readFleetState } from '../../daemon/ephemeral/state/state-store.js';
import { getConvexUrl } from '../../infrastructure/convex/client.js';
import { formatError } from '../../utils/error-formatting.js';

async function machineCount(convexUrl: string): Promise<number> {
  try {
    const client = await connectFleet({ requireRunning: true, timeoutMs: 2000, convexUrl });
    return (await client.status()).machines;
  } catch {
    const { state } = await readFleetState(undefined, convexUrl);
    return Object.keys(state.machines).length;
  }
}

export async function fleetDaemonStatus(options: { requireRunning?: boolean }): Promise<void> {
  const convexUrl = getConvexUrl();

  if (!isFleetDaemonAlive(undefined, convexUrl)) {
    if (options.requireRunning === true) {
      formatError('The fleet daemon is not running.', ['Run: chatroom ephemeral daemon start']);
      process.exit(1);
    }
    console.log('⚪ Fleet daemon is not running');
    console.log('');
    console.log('To start the fleet daemon:');
    console.log('   chatroom ephemeral daemon start');
    return;
  }

  console.log('✅ Fleet daemon is running');
  console.log(`   Backend: ${convexUrl}`);
  console.log(`   PID: ${readFleetPid(undefined, convexUrl)}`);
  console.log(`   Channel: ${socketPath(undefined, convexUrl)}`);
  console.log(`   State dir: ${fleetDir(undefined, convexUrl)}`);
  console.log(`   Machines: ${await machineCount(convexUrl)}`);
}
