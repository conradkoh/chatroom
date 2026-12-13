/**
 * Delete one ephemeral chatroom through the host.
 *
 * The chatroom row must survive until the container and the host temp folder
 * are gone. When a host ever claimed the setup, the delete moves to `requested`
 * and a fleet host removes the machine and the temp folder before it
 * acknowledges; the acknowledgement is the transaction that deletes the rows.
 *
 * A setup no host ever claimed deletes immediately: no host work exists.
 */

import { ConvexError } from 'convex/values';

import { requireOwnedEphemeralSetup } from './create-ephemeral-chatroom';
import { BACKEND_ERROR_CODES } from '../../../../config/errorCodes';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import type { EphemeralCleanupKind } from '../../entities/chatroom';
import { deleteEphemeralMachine } from '../machine/delete-ephemeral-machine';

export type DeleteEphemeralChatroomStatus = 'deleted' | 'pending' | 'delete-failed';

export interface DeleteEphemeralChatroomResult {
  status: DeleteEphemeralChatroomStatus;
}

function conflict(message: string): ConvexError<{ code: string; message: string }> {
  return new ConvexError({ code: BACKEND_ERROR_CODES.CONFLICT, message });
}

/** Remove the setup, the primary selection and every workspace row. */
export async function deleteEphemeralChatroomFacts(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<void> {
  const setup = await ctx.db
    .query('chatroom_ephemeralSetups')
    .withIndex('by_chatroomId', (q) => q.eq('chatroomId', chatroomId))
    .first();
  if (setup !== null) await ctx.db.delete('chatroom_ephemeralSetups', setup._id);

  const primary = await ctx.db
    .query('chatroom_primaryWorkspaces')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
    .first();
  if (primary !== null) await ctx.db.delete('chatroom_primaryWorkspaces', primary._id);

  const workspaces = await ctx.db
    .query('chatroom_workspaces')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
    .collect();
  for (const workspace of workspaces) {
    await ctx.db.delete('chatroom_workspaces', workspace._id);
  }
}

/** Remove the facts, then the room. Unchanged behaviour for the delete outcome. */
export async function deleteEphemeralChatroomRows(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<void> {
  await deleteEphemeralChatroomFacts(ctx, chatroomId);
  await ctx.db.delete('chatroom_rooms', chatroomId);
}

/** True when a host ever claimed the setup, so host cleanup is required. */
export async function needsHostCleanup(
  ctx: MutationCtx,
  setup: {
    machineId?: string | undefined;
    startRequestId?: Id<'chatroom_ephemeralStartRequests'> | undefined;
  }
): Promise<boolean> {
  if (setup.machineId !== undefined) return true;
  if (setup.startRequestId === undefined) return false;
  const request = await ctx.db.get('chatroom_ephemeralStartRequests', setup.startRequestId);
  return request?.hostId !== undefined;
}

/** The machine row and credential, through the existing deletion path. */
export async function deleteSetupMachine(
  ctx: MutationCtx,
  input: { userId: Id<'users'>; machineId: string | undefined }
): Promise<void> {
  if (input.machineId === undefined) return;
  await deleteEphemeralMachine(ctx, { userId: input.userId, machineId: input.machineId });
}

/** Queue one host cleanup and record what the acknowledgement must do. */
export async function requestEphemeralCleanup(
  ctx: MutationCtx,
  input: {
    setupId: Id<'chatroom_ephemeralSetups'>;
    kind: EphemeralCleanupKind;
    hostId: string | undefined;
    now: number;
  }
): Promise<void> {
  await ctx.db.patch('chatroom_ephemeralSetups', input.setupId, {
    deleteState: 'requested',
    cleanupKind: input.kind,
    deleteRequestedAt: input.now,
    deleteHostId: input.hostId,
    deleteLeaseExpiresAt: undefined,
    deleteAttemptCount: 0,
    deleteError: undefined,
    updatedAt: input.now,
  });
}

/** Reset a failed cleanup for one explicit retry. Keeps `cleanupKind`. */
export async function requeueEphemeralCleanup(
  ctx: MutationCtx,
  setup: { _id: Id<'chatroom_ephemeralSetups'> },
  now: number
): Promise<void> {
  await ctx.db.patch('chatroom_ephemeralSetups', setup._id, {
    deleteState: 'requested',
    deleteRequestedAt: now,
    deleteHostId: undefined,
    deleteLeaseExpiresAt: undefined,
    deleteAttemptCount: 0,
    deleteError: undefined,
    updatedAt: now,
  });
}

/**
 * Delete one ephemeral chatroom, or ask a host to finish the host-side work.
 * A repeat call is idempotent and returns the current state; a call on a failed
 * delete is the explicit user retry that resets it.
 */
// fallow-ignore-next-line complexity
export async function deleteEphemeralChatroom(
  ctx: MutationCtx,
  input: { userId: Id<'users'>; chatroomId: Id<'chatroom_rooms'>; now: number }
): Promise<DeleteEphemeralChatroomResult> {
  const { setup } = await requireOwnedEphemeralSetup(ctx, input.userId, input.chatroomId);
  if (setup.cleanupKind === 'archive') {
    throw conflict('This archived chatroom only retries its machine cleanup');
  }

  if (setup.deleteState === 'requested' || setup.deleteState === 'claimed') {
    return { status: 'pending' };
  }
  if (setup.deleteState === 'failed') {
    await requeueEphemeralCleanup(ctx, setup, input.now);
    return { status: 'pending' };
  }

  if (!(await needsHostCleanup(ctx, setup))) {
    await deleteSetupMachine(ctx, { userId: input.userId, machineId: setup.machineId });
    await deleteEphemeralChatroomRows(ctx, input.chatroomId);
    return { status: 'deleted' };
  }

  const request =
    setup.startRequestId === undefined
      ? null
      : await ctx.db.get('chatroom_ephemeralStartRequests', setup.startRequestId);
  await requestEphemeralCleanup(ctx, {
    setupId: setup._id,
    kind: 'delete',
    hostId: request?.hostId,
    now: input.now,
  });
  return { status: 'pending' };
}

/** A child whose parent row is gone reports a missing parent but still deletes. */
export async function isMissingParent(
  ctx: QueryCtx | MutationCtx,
  parentChatroomId: Id<'chatroom_rooms'> | undefined
): Promise<boolean> {
  if (parentChatroomId === undefined) return true;
  return (await ctx.db.get('chatroom_rooms', parentChatroomId)) === null;
}
