/**
 * Daemon Stop Command
 *
 * Stop the running machine daemon.
 */

import { isDaemonRunning, removePid, stopExistingDaemons } from './pid.js';
import { stopFleetDaemon } from '../ephemeral/daemon-stop.js';

/**
 * Stop the daemon
 */
// fallow-ignore-next-line complexity
export async function daemonStop(): Promise<void> {
  const { running, pid } = isDaemonRunning();

  const stopped = await stopExistingDaemons();
  removePid();
  const fleet = await stopFleetDaemon();

  if (!running && stopped.length === 0 && !fleet.wasRunning) {
    console.log(`⚪ Daemon is not running`);
    return;
  }

  if (stopped.length === 0 && pid !== null) {
    console.log(`Stopping daemon (PID: ${pid})...`);
  }

  console.log(`✅ Daemon stopped`);
  if (fleet.wasRunning) {
    console.log(`✅ Fleet daemon stopped (${fleet.stopped} machines stopped)`);
  }
}
