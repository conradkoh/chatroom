/**
 * Daemon-less fallback for `list` and `delete`.
 *
 * A dead daemon must not make R6 false: the next `list` still reports every
 * container, and every container stays deletable. The fallback is allowed only
 * when the PID is provably dead, so a live-but-unresponsive daemon is reported
 * as such rather than raced.
 */

import { deleteContainer } from '../application/delete-container.js';
import { listFleetContainers } from '../application/list-containers.js';
import type { BaseDeps } from '../deps.js';
import { isFleetDaemonAlive } from '../liveness.js';
import type { DeleteView, FleetContainerView } from '../protocol.js';
import { FleetCauseError } from '../runtime/errors.js';

/** Throw when a live fleet daemon owns the state, so the caller must use the channel. */
export function assertFleetDaemonAbsent(homeDir?: string): void {
  if (isFleetDaemonAlive(homeDir)) {
    throw new FleetCauseError(
      'daemon-not-running',
      'The fleet daemon is running but not answering.',
      ['Run: chatroom ephemeral daemon status', 'Then run: chatroom ephemeral daemon stop']
    );
  }
}

/** Read the fleet without the daemon. */
export async function listFleetLocally(deps: BaseDeps): Promise<FleetContainerView[]> {
  return listFleetContainers(deps);
}

/** Delete one container without the daemon. */
export async function deleteFleetContainerLocally(
  deps: BaseDeps,
  containerId: string
): Promise<DeleteView> {
  return deleteContainer(deps, { containerId });
}
