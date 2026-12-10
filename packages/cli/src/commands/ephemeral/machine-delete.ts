/**
 * `chatroom ephemeral machine delete`.
 *
 * Uses the daemon when it is alive and the local path only when the PID is
 * provably dead. Revokes the credential, removes the Docker container and
 * forgets the record. A vanished Docker container still clears its record and
 * exits 0.
 */

import { failWithCause } from './options.js';
import { renderDelete } from './output.js';
import { deleteMachine } from '../../daemon/ephemeral/application/delete-machine.js';
import { connectFleet } from '../../daemon/ephemeral/client/fleet-channel-client.js';
import { assertFleetDaemonAbsent, isFleetDaemonAlive } from '../../daemon/ephemeral/liveness.js';
import type { DeleteView } from '../../daemon/ephemeral/protocol.js';
import { createDockerodeRuntime } from '../../daemon/ephemeral/runtime/dockerode-runtime.js';
import { FleetCauseError } from '../../daemon/ephemeral/runtime/errors.js';

// fallow-ignore-next-line complexity
async function deleteView(machineId: string): Promise<DeleteView> {
  if (isFleetDaemonAlive()) {
    try {
      const client = await connectFleet({ requireRunning: false });
      return await client.delete({ machineId });
    } catch (error) {
      const channelGone = error instanceof FleetCauseError && error.cause === 'daemon-not-running';
      if (!channelGone || isFleetDaemonAlive()) throw error;
    }
  }

  assertFleetDaemonAbsent();
  const warn = (message: string): void => {
    console.error(`⚠️  ${message}`);
  };
  return deleteMachine({ runtime: createDockerodeRuntime(), warn }, { machineId });
}

export async function machineDelete(options: { machineId: string }): Promise<void> {
  try {
    renderDelete(await deleteView(options.machineId));
  } catch (error) {
    failWithCause(error);
  }
}
