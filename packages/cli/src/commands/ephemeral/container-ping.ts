/**
 * `chatroom ephemeral container ping`.
 *
 * One authenticated probe. Exit 0 only when the chatroom CLI inside the
 * container answered with the right credential. One of four named causes
 * explains every failure.
 */

import { failWithCause } from './options.js';
import { renderPing } from './output.js';
import { connectFleet } from '../../daemon/ephemeral/client/fleet-channel-client.js';

export async function containerPing(options: { containerId: string }): Promise<void> {
  try {
    const client = await connectFleet({ requireRunning: true });
    renderPing(await client.ping({ containerId: options.containerId }));
  } catch (error) {
    failWithCause(error);
  }
}
