/**
 * `chatroom ephemeral machine ping`.
 *
 * One authenticated probe. Exit 0 only when the chatroom CLI inside the
 * machine answered with the right credential. One of four named causes
 * explains every failure.
 */

import { failWithCause } from './options.js';
import { renderPing } from './output.js';
import { connectFleet } from '../../daemon/ephemeral/client/fleet-channel-client.js';

export async function machinePing(options: { machineId: string }): Promise<void> {
  try {
    const client = await connectFleet({ requireRunning: true });
    renderPing(await client.ping({ machineId: options.machineId }));
  } catch (error) {
    failWithCause(error);
  }
}
