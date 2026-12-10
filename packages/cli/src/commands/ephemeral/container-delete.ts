/**
 * `chatroom ephemeral container delete`.
 *
 * Uses the daemon when it is alive and the local path only when the PID is
 * provably dead. Revokes the credential, removes the container and forgets the
 * record. A vanished container still clears its record and exits 0.
 */

import { failWithCause } from './options.js';
import { renderDelete } from './output.js';
import { connectFleet } from '../../daemon/ephemeral/client/fleet-channel-client.js';
import { isFleetDaemonAlive } from '../../daemon/ephemeral/liveness.js';
import type { DeleteView } from '../../daemon/ephemeral/protocol.js';
import { createDockerodeRuntime } from '../../daemon/ephemeral/runtime/dockerode-runtime.js';
import { FleetCauseError } from '../../daemon/ephemeral/runtime/errors.js';
import {
  assertFleetDaemonAbsent,
  deleteFleetContainerLocally,
} from '../../daemon/ephemeral/state/local-fallback.js';

// fallow-ignore-next-line complexity
async function deleteView(containerId: string): Promise<DeleteView> {
  if (isFleetDaemonAlive()) {
    try {
      const client = await connectFleet({ requireRunning: false });
      return await client.delete({ containerId });
    } catch (error) {
      const channelGone = error instanceof FleetCauseError && error.cause === 'daemon-not-running';
      if (!channelGone || isFleetDaemonAlive()) throw error;
    }
  }

  assertFleetDaemonAbsent();
  const warn = (message: string): void => {
    console.error(`⚠️  ${message}`);
  };
  return deleteFleetContainerLocally({ runtime: createDockerodeRuntime(), warn }, containerId);
}

export async function containerDelete(options: { containerId: string }): Promise<void> {
  try {
    renderDelete(await deleteView(options.containerId));
  } catch (error) {
    failWithCause(error);
  }
}
