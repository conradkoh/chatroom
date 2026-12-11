/**
 * Queue one host backend delete.
 *
 * The only host backend write that remains is the delete. The in-machine daemon
 * owns identity, liveness, status and capabilities, so this module has no
 * payload mapping and no upsert path.
 */

import type { MachineSyncPort } from './sync-port.js';
import { getErrorMessage } from '../../../utils/convex-error.js';
import type { BackendDeleteOutcome } from '../protocol.js';

/** Queue one delete. A queue failure warns and never fails the command. */
export async function enqueueRecordDelete(
  port: MachineSyncPort | undefined,
  machineId: string,
  warn?: (message: string) => void
): Promise<BackendDeleteOutcome> {
  if (port === undefined) return { status: 'skipped', reason: 'no backend session' };
  try {
    return await port.enqueueDelete(machineId);
  } catch (error) {
    const message = getErrorMessage(error);
    warn?.(`Could not queue the backend delete for ${machineId}: ${message}`);
    return { status: 'skipped', reason: `could not queue the backend delete: ${message}` };
  }
}
