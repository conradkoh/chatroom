/**
 * Delete one fleet container.
 *
 * Revoke, remove, forget. A container is a fleet container only when it
 * carries both fleet labels; an id without them is unknown and nothing
 * changes, so a pasted legacy breakout id cannot destroy that container.
 *
 * A record whose container already vanished still clears and exits 0.
 */

import * as fs from 'node:fs/promises';
import { sep } from 'node:path';

import { revokeCredential } from '../credentials/credential-store.js';
import type { BaseDeps } from '../deps.js';
import { credentialsDir } from '../paths.js';
import { shortIdOf } from '../protocol.js';
import type { DeleteView } from '../protocol.js';
import { FleetCauseError } from '../runtime/errors.js';
import {
  FLEET_ID_LABEL,
  FLEET_MANAGED_LABEL,
  FLEET_MANAGED_VALUE,
} from '../runtime/runtime-port.js';
import type { FleetRuntimeContainer } from '../runtime/runtime-port.js';
import { readFleetState, updateFleetState } from '../state/state-store.js';

function isFleetContainer(container: FleetRuntimeContainer): boolean {
  return (
    container.labels[FLEET_MANAGED_LABEL] === FLEET_MANAGED_VALUE &&
    typeof container.labels[FLEET_ID_LABEL] === 'string' &&
    container.labels[FLEET_ID_LABEL].length > 0
  );
}

/** Remove one host credential file only when it lives under the fleet credentials directory. */
async function revokeMountedCredential(
  hostPath: string | undefined,
  homeDir: string | undefined
): Promise<void> {
  if (hostPath === undefined) return;
  const root = `${credentialsDir(homeDir)}${sep}`;
  if (!hostPath.startsWith(root)) return;
  try {
    await fs.unlink(hostPath);
  } catch {
    // Already gone.
  }
}

/** Delete one container, its credential and its record. */
// fallow-ignore-next-line complexity
export async function deleteContainer(
  deps: BaseDeps,
  input: { containerId: string }
): Promise<DeleteView> {
  const { state } = await readFleetState(deps.homeDir);
  const record = state.containers[input.containerId];
  const container = await deps.runtime.inspect(input.containerId);

  if (container !== null && !isFleetContainer(container)) {
    throw new FleetCauseError(
      'unknown-container',
      `Container ${shortIdOf(input.containerId)} is not a fleet container.`,
      ['Run: chatroom ephemeral container list']
    );
  }
  if (record === undefined && container === null) {
    throw new FleetCauseError(
      'unknown-container',
      `No fleet container matches ${input.containerId}.`,
      ['Run: chatroom ephemeral container list']
    );
  }

  if (record !== undefined) await revokeCredential(record.credentialId, deps.homeDir);
  await revokeMountedCredential(container?.credentialHostPath, deps.homeDir);

  if (container !== null) await deps.runtime.remove(input.containerId);

  if (record !== undefined) {
    await updateFleetState((next) => {
      delete next.containers[input.containerId];
      return next;
    }, deps.homeDir);
  }

  return {
    containerId: input.containerId,
    shortId: shortIdOf(input.containerId),
    removed: container !== null ? 'container' : 'record-only',
  };
}
