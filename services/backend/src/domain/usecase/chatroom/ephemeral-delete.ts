/**
 * Host-pulled ephemeral chatroom deletion.
 *
 * The fleet daemon already polls for start requests. A delete is one more
 * claim in the same loop: the setup row is the queue entry, so no second queue
 * table and no backend-to-host push is added.
 *
 * Order is the invariant: the host removes the container and the temp folder
 * first; only the acknowledgement deletes the chatroom, setup and workspace
 * rows.
 */

import { ConvexError } from 'convex/values';

import { deleteEphemeralChatroomRows } from './delete-ephemeral-chatroom';
import { BACKEND_ERROR_CODES } from '../../../../config/errorCodes';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { EPHEMERAL_DELETE_LEASE_MS } from '../../entities/chatroom';
import { deleteEphemeralMachine } from '../machine/delete-ephemeral-machine';

/** How many requested deletes one claim pass inspects. */
const DELETE_CLAIM_BATCH = 20;

export interface ClaimedEphemeralDelete {
  chatroomId: Id<'chatroom_rooms'>;
  machineId?: string;
  attemptCount: number;
}

function conflict(message: string): ConvexError<{ code: string; message: string }> {
  return new ConvexError({ code: BACKEND_ERROR_CODES.CONFLICT, message });
}

/** Load one setup by chatroom id. */
async function setupForChatroom(ctx: MutationCtx, chatroomId: Id<'chatroom_rooms'>) {
  return await ctx.db
    .query('chatroom_ephemeralSetups')
    .withIndex('by_chatroomId', (q) => q.eq('chatroomId', chatroomId))
    .first();
}

/**
 * Claim the owner's oldest requested delete for this host. A delete targeted
 * at another host is skipped, so two hosts never remove the same machine.
 */
export async function claimNextEphemeralDelete(
  ctx: MutationCtx,
  input: { userId: Id<'users'>; hostId: string; now: number }
): Promise<ClaimedEphemeralDelete | null> {
  const rows = await ctx.db
    .query('chatroom_ephemeralSetups')
    .withIndex('by_userId_deleteState_deleteRequestedAt', (q) =>
      q.eq('userId', input.userId).eq('deleteState', 'requested')
    )
    .order('asc')
    .take(DELETE_CLAIM_BATCH);

  const row = rows.find(
    (candidate) => candidate.deleteHostId === undefined || candidate.deleteHostId === input.hostId
  );
  if (row === undefined) return null;

  const attemptCount = (row.deleteAttemptCount ?? 0) + 1;
  await ctx.db.patch('chatroom_ephemeralSetups', row._id, {
    deleteState: 'claimed',
    // Record the claim holder so the acknowledgement can prove the same host
    // finished the work. A user retry clears this field, so the first host to
    // claim the retried delete becomes the holder.
    deleteHostId: input.hostId,
    deleteAttemptCount: attemptCount,
    deleteLeaseExpiresAt: input.now + EPHEMERAL_DELETE_LEASE_MS,
    deleteRequestedAt: input.now,
    updatedAt: input.now,
  });

  return {
    chatroomId: row.chatroomId,
    attemptCount,
    ...(row.machineId === undefined ? {} : { machineId: row.machineId }),
  };
}

/** Require the caller holds (or held) the delete claim for this row. */
function assertClaimHolder(
  row: { deleteState?: string | undefined; deleteHostId?: string | undefined },
  hostId: string
): void {
  if (row.deleteState !== 'claimed' && row.deleteState !== 'requested') {
    throw conflict('This delete is not claimed');
  }
  if (row.deleteHostId !== hostId) {
    throw conflict('Another host holds this delete');
  }
}

/**
 * Acknowledge one delete. This is the only place the chatroom, setup and
 * workspace rows are removed, so the machine row cannot outlive the chatroom.
 */
export async function acknowledgeEphemeralDelete(
  ctx: MutationCtx,
  input: { userId: Id<'users'>; chatroomId: Id<'chatroom_rooms'>; hostId: string; now: number }
): Promise<{ deleted: true }> {
  const setup = await setupForChatroom(ctx, input.chatroomId);
  // A repeat acknowledgement after the rows are gone is a success.
  if (setup === null) return { deleted: true };
  if (setup.userId !== input.userId) throw conflict('This delete belongs to another user');
  assertClaimHolder(setup, input.hostId);

  if (setup.machineId !== undefined) {
    await deleteEphemeralMachine(ctx, {
      userId: input.userId,
      machineId: setup.machineId,
    });
  }
  await deleteEphemeralChatroomRows(ctx, input.chatroomId);
  return { deleted: true };
}

/** Record one host-side delete failure so the nested row can show a reason. */
export async function failEphemeralDelete(
  ctx: MutationCtx,
  input: {
    userId: Id<'users'>;
    chatroomId: Id<'chatroom_rooms'>;
    hostId: string;
    reason: string;
    now: number;
  }
): Promise<void> {
  const setup = await setupForChatroom(ctx, input.chatroomId);
  if (setup === null) return;
  if (setup.userId !== input.userId) throw conflict('This delete belongs to another user');
  assertClaimHolder(setup, input.hostId);

  const reason = input.reason.trim().slice(0, 500);
  await ctx.db.patch('chatroom_ephemeralSetups', setup._id, {
    deleteState: 'failed',
    deleteError: reason.length > 0 ? reason : 'The host could not delete this chatroom.',
    deleteLeaseExpiresAt: undefined,
    updatedAt: input.now,
  });
}
