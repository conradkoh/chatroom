/**
 * `chatroom ephemeral container list`.
 *
 * Uses the daemon when it is alive. When the PID is provably dead, reads the
 * state file and the Docker label query directly, so `list` works with a dead
 * daemon and never hangs.
 */

import { failWithCause, parseFormat } from './options.js';
import { renderList } from './output.js';
import { listFleetContainers } from '../../daemon/ephemeral/application/list-containers.js';
import { connectFleet } from '../../daemon/ephemeral/client/fleet-channel-client.js';
import { isFleetDaemonAlive } from '../../daemon/ephemeral/liveness.js';
import type { FleetContainerView } from '../../daemon/ephemeral/protocol.js';
import { createDockerodeRuntime } from '../../daemon/ephemeral/runtime/dockerode-runtime.js';
import { FleetCauseError } from '../../daemon/ephemeral/runtime/errors.js';

function warn(message: string): void {
  console.error(`⚠️  ${message}`);
}

async function listThroughDaemon(): Promise<FleetContainerView[]> {
  const client = await connectFleet({ requireRunning: false });
  return client.list();
}

// fallow-ignore-next-line complexity
async function listViews(): Promise<FleetContainerView[]> {
  if (isFleetDaemonAlive()) {
    try {
      return await listThroughDaemon();
    } catch (error) {
      const channelGone = error instanceof FleetCauseError && error.cause === 'daemon-not-running';
      if (!channelGone || isFleetDaemonAlive()) throw error;
    }
  }
  return listFleetContainers({ runtime: createDockerodeRuntime(), warn });
}

export async function containerList(options: { format: string }): Promise<void> {
  try {
    const format = parseFormat(options.format);
    renderList(await listViews(), format);
  } catch (error) {
    failWithCause(error);
  }
}
