/**
 * Host record to mirror payload.
 *
 * The single mapping from the fleet state file to the backend mirror. The card
 * shows two states, `Running` and `Stopped`; the host records three. `orphaned`
 * and `not-found` therefore map to `stopped`, because the card must never show
 * a state it cannot render. `machine list` stays authoritative for the host
 * state.
 */

import { hostname as osHostname } from 'node:os';

import type { MirroredFleetState, OutboxPayload } from './outbox-entry-schema.js';
import type { MachineSyncPort } from './sync-port.js';
import { getErrorMessage } from '../../../utils/convex-error.js';
import type { MirrorDeleteOutcome } from '../protocol.js';
import { shortIdOf } from '../protocol.js';
import type { MachineRecord, RecordedState } from '../state/state-store.js';

/** The host identity that the mirror writes. */
export interface SyncHost {
  hostname: string;
  os: string;
}

/** Fall back to this host when the caller has no explicit host identity. */
function defaultSyncHost(): SyncHost {
  return { hostname: osHostname(), os: process.platform };
}

/** Map the host state to the mirrored state. Only `running` stays running. */
// fallow-ignore-next-line unused-export
export function mirrorState(recorded: RecordedState): MirroredFleetState {
  return recorded === 'running' ? 'running' : 'stopped';
}

/** The backend row key: the first 12 characters of the runtime id. */
export function machineIdForRecord(record: Pick<MachineRecord, 'id'>): string {
  return shortIdOf(record.id);
}

/** Build the mirror payload for one fleet record. */
export function payloadForRecord(
  record: MachineRecord,
  host: SyncHost = defaultSyncHost()
): OutboxPayload {
  return {
    hostname: host.hostname,
    os: host.os,
    fleetState: mirrorState(record.recordedState),
    fleetImage: record.image,
    fleetCreatedAt: Date.parse(record.createdAt),
  };
}

/** Queue one record as an upsert. A queue failure warns and never fails the command. */
export async function enqueueRecordUpsert(
  port: MachineSyncPort | undefined,
  record: MachineRecord,
  warn?: (message: string) => void
): Promise<void> {
  if (port === undefined) return;
  const machineId = machineIdForRecord(record);
  try {
    await port.enqueueUpsert(machineId, payloadForRecord(record));
  } catch (error) {
    warn?.(`Could not queue the mirror write for ${machineId}: ${getErrorMessage(error)}`);
  }
}

/** Queue one delete. A queue failure warns and never fails the command. */
export async function enqueueRecordDelete(
  port: MachineSyncPort | undefined,
  machineId: string,
  warn?: (message: string) => void
): Promise<MirrorDeleteOutcome> {
  if (port === undefined) return { status: 'skipped', reason: 'no backend session' };
  try {
    return await port.enqueueDelete(machineId);
  } catch (error) {
    const message = getErrorMessage(error);
    warn?.(`Could not queue the mirror delete for ${machineId}: ${message}`);
    return { status: 'skipped', reason: `could not queue the mirror delete: ${message}` };
  }
}
