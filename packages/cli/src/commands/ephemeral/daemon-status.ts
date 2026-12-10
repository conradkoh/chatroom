/**
 * `chatroom ephemeral daemon status`.
 *
 * Prints running or not running, the PID, the channel address, the state
 * directory and the fleet container count. `--require-running` is the only
 * condition that exits 1.
 */

import { connectFleet } from '../../daemon/ephemeral/client/fleet-channel-client.js';
import { isFleetDaemonAlive, readFleetPid } from '../../daemon/ephemeral/liveness.js';
import { fleetDir, socketPath } from '../../daemon/ephemeral/paths.js';
import { readFleetState } from '../../daemon/ephemeral/state/state-store.js';
import { formatError } from '../../utils/error-formatting.js';

async function containerCount(): Promise<number> {
  try {
    const client = await connectFleet({ requireRunning: true, timeoutMs: 2000 });
    return (await client.status()).containers;
  } catch {
    const { state } = await readFleetState();
    return Object.keys(state.containers).length;
  }
}

export async function fleetDaemonStatus(options: { requireRunning?: boolean }): Promise<void> {
  if (!isFleetDaemonAlive()) {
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
  console.log(`   PID: ${readFleetPid()}`);
  console.log(`   Channel: ${socketPath()}`);
  console.log(`   State dir: ${fleetDir()}`);
  console.log(`   Containers: ${await containerCount()}`);
}
