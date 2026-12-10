/**
 * `chatroom ephemeral machine create`.
 *
 * Requires a running fleet daemon. Sends one create request and prints the new
 * machine only after the chatroom CLI in the machine answered its handshake.
 */

import { failWithCause, parseFormat, parseType } from './options.js';
import { renderCreate } from './output.js';
import { connectFleet } from '../../daemon/ephemeral/client/fleet-channel-client.js';
import { fleetImageRef } from '../../daemon/ephemeral/image.js';
import { getVersion } from '../../version.js';

export async function machineCreate(options: {
  type: string;
  format: string;
  fromDir?: string;
}): Promise<void> {
  try {
    const type = parseType(options.type);
    const format = parseFormat(options.format);
    const client = await connectFleet({ requireRunning: true });
    const view = await client.create({
      type,
      image: fleetImageRef(getVersion()),
      ...(options.fromDir === undefined ? {} : { fromDir: options.fromDir }),
    });
    renderCreate(view, format);
  } catch (error) {
    failWithCause(error);
  }
}
