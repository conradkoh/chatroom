/**
 * `chatroom ephemeral daemon status`.
 *
 * Prints running or not running, the backend URL, the PID and the scoped state
 * directory. `--require-running` is the only condition that exits 1.
 */

import {
  isFleetDaemonAlive,
  readFleetPid,
} from '../../daemon/ephemeral/application/daemon-lifecycle.js';
import { fleetDir } from '../../daemon/ephemeral/paths.js';
import { getConvexUrl } from '../../infrastructure/convex/client.js';
import { formatError } from '../../utils/error-formatting.js';

export async function fleetDaemonStatus(options: { requireRunning?: boolean }): Promise<void> {
  const convexUrl = getConvexUrl();

  if (!isFleetDaemonAlive(undefined, convexUrl)) {
    if (options.requireRunning === true) {
      formatError('The workspace host daemon is not running.', [
        'Run: chatroom ephemeral daemon start',
      ]);
      process.exit(1);
    }
    console.log('⚪ Workspace host daemon is not running');
    console.log('');
    console.log('To start the workspace host daemon:');
    console.log('   chatroom ephemeral daemon start');
    return;
  }

  console.log('✅ Workspace host daemon is running');
  console.log(`   Backend: ${convexUrl}`);
  console.log(`   PID: ${readFleetPid(undefined, convexUrl)}`);
  console.log(`   State dir: ${fleetDir(undefined, convexUrl)}`);
}
