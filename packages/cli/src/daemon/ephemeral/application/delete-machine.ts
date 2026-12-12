/**
 * Delete one ephemeral machine.
 *
 * Revoke, remove, forget. A machine is a fleet machine only when its Docker
 * container carries both fleet labels for this scope's fleet id; an id without
 * them, or a container from another scope, is unknown and nothing changes, so a
 * pasted legacy breakout id or another URL's id cannot destroy that Docker
 * container.
 *
 * A record whose Docker container already vanished still clears and exits 0.
 */

import * as fs from 'node:fs/promises';
import { sep } from 'node:path';

import {
  revokeAuthCredential,
  revokeCredential,
  revokeGitHubToken,
} from '../credentials/credential-store.js';
import type { BaseDeps } from '../deps.js';
import { credentialsDir } from '../paths.js';
import { shortIdOf } from '../protocol.js';
import type { DeleteView } from '../protocol.js';
import { resolveRuntimeId } from './resolve-runtime-id.js';
import { FleetCauseError } from '../runtime/errors.js';
import { isFleetMachineInScope } from '../runtime/runtime-port.js';
import { readFleetState, updateFleetState } from '../state/state-store.js';
import { enqueueRecordDelete } from '../sync/enqueue-delete.js';
import { removeWorkspaceDir } from '../workspace/workspace-copy.js';

/** Remove one host credential file only when it lives under the fleet credentials directory. */
async function revokeMountedCredential(
  hostPath: string | undefined,
  homeDir: string | undefined,
  convexUrl: string | undefined
): Promise<void> {
  if (hostPath === undefined) return;
  const root = `${credentialsDir(homeDir, convexUrl)}${sep}`;
  if (!hostPath.startsWith(root)) return;
  try {
    await fs.unlink(hostPath);
  } catch {
    // Already gone.
  }
}

/** Delete one ephemeral machine, its credential and its record. */
// fallow-ignore-next-line complexity
export async function deleteMachine(
  deps: BaseDeps,
  input: { machineId: string }
): Promise<DeleteView> {
  const { state } = await readFleetState(deps.homeDir, deps.convexUrl);
  const runtimeId = (await resolveRuntimeId(deps, input.machineId)) ?? input.machineId;
  const record = state.machines[runtimeId];
  const container = await deps.runtime.inspect(runtimeId);

  if (container !== null && !isFleetMachineInScope(container, state.fleetId)) {
    throw new FleetCauseError(
      'unknown-machine',
      `Ephemeral machine ${shortIdOf(runtimeId)} is not a fleet machine in this scope.`,
      ['Run: chatroom ephemeral machine list']
    );
  }
  if (record === undefined && container === null) {
    throw new FleetCauseError(
      'unknown-machine',
      `No ephemeral machine matches ${input.machineId}.`,
      ['Run: chatroom ephemeral machine list']
    );
  }

  if (record !== undefined) {
    await revokeCredential(record.credentialId, deps.homeDir, deps.convexUrl);
    if (record.authCredentialId !== undefined) {
      await revokeAuthCredential(record.authCredentialId, deps.homeDir, deps.convexUrl);
    }
    if (record.githubTokenId !== undefined) {
      await revokeGitHubToken(record.githubTokenId, deps.homeDir, deps.convexUrl);
    }
  }
  await revokeMountedCredential(container?.credentialHostPath, deps.homeDir, deps.convexUrl);
  await revokeMountedCredential(container?.authCredentialHostPath, deps.homeDir, deps.convexUrl);
  await revokeMountedCredential(container?.githubTokenHostPath, deps.homeDir, deps.convexUrl);

  if (container !== null) await deps.runtime.remove(runtimeId);

  if (record !== undefined) {
    await updateFleetState(
      (next) => {
        delete next.machines[runtimeId];
        return next;
      },
      deps.homeDir,
      deps.convexUrl
    );
  }

  // A chatroom-owned machine also owns its copied workspace. Remove it with
  // the machine, including when the container was already gone.
  if (record?.ephemeralChatroomId !== undefined) {
    await removeWorkspaceDir(record.ephemeralChatroomId, deps.homeDir, deps.convexUrl);
  }

  // A host delete is terminal. Queue it after the local record is gone, on the
  // container path and the record-only path, so a lost local record still
  // removes a stale backend row. The daemon waits for its flush and reports the
  // backend delete outcome; the local fallback reports a pending entry.
  const backend = await enqueueRecordDelete(deps.sync, shortIdOf(runtimeId), deps.warn);

  return {
    machineId: shortIdOf(runtimeId),
    runtimeId,
    removed: container !== null ? 'docker-container' : 'record-only',
    backend,
  };
}
