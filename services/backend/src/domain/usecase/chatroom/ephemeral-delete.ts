/**
 * Host-pulled ephemeral chatroom deletion.
 *
 * The workspace host already polls for start requests. A delete is one more
 * claim in the same loop: the setup row is the queue entry, so no second queue
 * table and no backend-to-host push is added.
 *
 * Order is the invariant: the host removes the copied workspace folder first.
 * An acknowledgement removes setup, preset selection and workspace facts.
 * Completion cleanup keeps the completed room, its messages and its read state.
 */

import { ConvexError } from 'convex/values';

import {
  deleteEphemeralChatroomFacts,
  deleteEphemeralChatroomRows,
} from './delete-ephemeral-chatroom';
import { BACKEND_ERROR_CODES } from '../../../../config/errorCodes';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { EPHEMERAL_DELETE_LEASE_MS } from '../../entities/chatroom';

/** How many requested deletes one claim pass inspects. */
const DELETE_CLAIM_BATCH = 20;

export interface ClaimedEphemeralDelete {
  chatroomId: Id<'chatroom_rooms'>;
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
 * at another host is skipped, so two hosts never remove the same copy.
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
    // Record the cleanup host so acknowledgements can verify its identity.
    // Explicit retries preserve this host binding.
    deleteHostId: input.hostId,
    deleteAttemptCount: attemptCount,
    deleteLeaseExpiresAt: input.now + EPHEMERAL_DELETE_LEASE_MS,
    deleteRequestedAt: input.now,
    updatedAt: input.now,
  });

  return {
    chatroomId: row.chatroomId,
    attemptCount,
  };
}

/**
 * Require the caller is the host this cleanup step is assigned to. The
 * recorded host holds the cleanup through `requested`, `claimed` and
 * `failed`: its acknowledgement follows a finished folder removal, so it is
 * the proof the rows need. Another host never acknowledges.
 */
function assertClaimHolder(
  row: Pick<Doc<'chatroom_ephemeralSetups'>, 'deleteState' | 'deleteHostId'>,
  hostId: string
): void {
  if (row.deleteState === undefined || row.deleteHostId === undefined) {
    throw conflict('This delete is not claimed');
  }
  if (row.deleteHostId !== hostId) {
    throw conflict('Another host holds this delete');
  }
}

/**
 * Keep the completed room and remove only its setup, preset selection, primary
 * and workspace facts. The room row, its messages and its read state stay.
 */
async function finishCompletionCleanup(
  ctx: MutationCtx,
  input: { chatroomId: Id<'chatroom_rooms'> }
): Promise<void> {
  const room = await ctx.db.get('chatroom_rooms', input.chatroomId);
  if (room !== null && room.status !== 'completed') {
    await ctx.db.patch('chatroom_rooms', input.chatroomId, { status: 'completed' });
  }
  await deleteEphemeralChatroomFacts(ctx, input.chatroomId);
}

/**
 * Apply one claimed cleanup: either keep the completed room or delete the room
 * with its facts.
 */
async function applyCleanupOutcome(
  ctx: MutationCtx,
  input: { userId: Id<'users'>; chatroomId: Id<'chatroom_rooms'> },
  setup: Doc<'chatroom_ephemeralSetups'>
): Promise<void> {
  // Stored `cleanupKind` value for a completed room; rename needs a migration.
  if (setup.cleanupKind === 'archive') {
    await finishCompletionCleanup(ctx, input);
    return;
  }
  await deleteEphemeralChatroomRows(ctx, input.chatroomId);
}

/**
 * Acknowledge one cleanup. This is the only place the chatroom, setup and
 * workspace rows are removed. A cleanup queued by completion keeps the completed
 * room and removes only facts.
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
  const [nextHostId, ...restHostIds] = setup.remainingCleanupHostIds ?? [];
  if (nextHostId !== undefined) {
    // Another host still holds a copied folder. Hand the cleanup to that host
    // before the final acknowledgement removes the chatroom facts.
    await ctx.db.patch('chatroom_ephemeralSetups', setup._id, {
      deleteState: 'requested',
      deleteHostId: nextHostId,
      remainingCleanupHostIds: restHostIds.length > 0 ? restHostIds : undefined,
      deleteRequestedAt: input.now,
      deleteLeaseExpiresAt: undefined,
      deleteAttemptCount: 0,
      deleteError: undefined,
      updatedAt: input.now,
    });
    return { deleted: true };
  }
  await applyCleanupOutcome(ctx, input, setup);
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
