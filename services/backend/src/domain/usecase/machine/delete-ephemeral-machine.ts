/**
 * Ephemeral machine delete — the backend half of the host delete.
 *
 * Slice 2 also mirrored ephemeral identity and state from the host. Slice 3
 * makes the in-machine daemon the single writer of its machine row, so the host
 * retains only the delete, and this use case retains only the delete path.
 *
 * Deletion goes through `startMachineDeletion`, the same tombstone-first path as
 * `machines.deleteMachine`. An absent row is `already_deleted`, not an error.
 * Credential revocation happens inside `startMachineDeletion`; an absent row
 * still revokes, so a repeat delete cannot leave a working token behind.
 */

import { ConvexError } from 'convex/values';

import { startMachineDeletion } from './delete-machine';
import { revokeMachineCredentialsForUser } from './machine-credential';
import { MACHINE_PURGE_BUDGET } from './machine-scoped-tables';
import { BACKEND_ERROR_CODES } from '../../../../config/errorCodes';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import {
  isValidMachineId,
  MAX_MACHINE_ID_LENGTH,
  normalizeMachineType,
} from '../../entities/machine';

export type DeleteEphemeralResult = { status: 'deleted' } | { status: 'already_deleted' };

type MachineRow = Doc<'chatroom_machines'>;

function invalidMachineId(): ConvexError<{ code: string; message: string; fields: string[] }> {
  return new ConvexError({
    code: BACKEND_ERROR_CODES.VALIDATION_ERROR,
    message: `machineId must be between 1 and ${MAX_MACHINE_ID_LENGTH} characters`,
    fields: ['machineId'],
  });
}

function notAuthorizedForMachine(): ConvexError<{ code: string; message: string }> {
  return new ConvexError({
    code: BACKEND_ERROR_CODES.NOT_AUTHORIZED_MACHINE,
    message: 'Not authorized for this machine',
  });
}

function machineTypeConflict(message: string): ConvexError<{ code: string; message: string }> {
  return new ConvexError({ code: BACKEND_ERROR_CODES.MACHINE_TYPE_CONFLICT, message });
}

function findMachineByMachineId(ctx: MutationCtx, machineId: string) {
  return ctx.db
    .query('chatroom_machines')
    .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
    .first();
}

/** Owner first, then type: a caller cannot probe another user's row type. */
function assertDeleteTarget(existing: MachineRow, userId: Id<'users'>): void {
  if (existing.userId !== userId) throw notAuthorizedForMachine();
  if (normalizeMachineType(existing.type) !== 'ephemeral') {
    throw machineTypeConflict('This machineId belongs to a registered machine');
  }
}

/**
 * Delete one ephemeral machine through the shared tombstone-first path. The caller
 * has already authenticated the session and the host is the deletion authority: it
 * already stopped the container, so this path does not require an offline status
 * (`requireOffline: false`). The row can still read online, because the host
 * deletes before the daemon's status flips. A missing status also counts as
 * offline.
 *
 * A row that is already gone still revokes its credentials, so a repeat delete
 * cannot leave a working token behind.
 */
export async function deleteEphemeralMachine(
  ctx: MutationCtx,
  input: { userId: Id<'users'>; machineId: string }
): Promise<DeleteEphemeralResult> {
  if (!isValidMachineId(input.machineId)) throw invalidMachineId();

  const existing = await findMachineByMachineId(ctx, input.machineId);
  if (!existing) {
    await revokeMachineCredentialsForUser(ctx, input.machineId, input.userId, 'machine-deleted');
    return { status: 'already_deleted' };
  }
  assertDeleteTarget(existing, input.userId);

  const result = await startMachineDeletion(ctx, {
    machineId: input.machineId,
    userId: input.userId,
    initiatedBy: 'user',
    inlineBudget: MACHINE_PURGE_BUDGET,
    requireOffline: false,
  });

  return result.status === 'deleted' ? { status: 'deleted' } : { status: 'already_deleted' };
}
