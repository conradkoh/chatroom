/**
 * Delete one ephemeral chatroom through the workspace host.
 *
 * The chatroom row must survive until the copied workspace folder is gone.
 * When a host ever copied or claimed the setup, the delete moves to `requested`
 * and a workspace host removes the copied folder before it acknowledges; the
 * acknowledgement is the transaction that deletes the rows.
 *
 * A setup with no host work deletes immediately.
 */

import { ConvexError } from 'convex/values';

import { requireOwnedEphemeralSetup } from './create-ephemeral-chatroom';
import { BACKEND_ERROR_CODES } from '../../../../config/errorCodes';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import type { EphemeralCleanupKind } from '../../entities/chatroom';
import { deletePresetSelectionsForChatroom } from '../agent/agent-model-presets';
import { deleteChatroomWorkspaceRows } from '../workspace/delete-chatroom-workspace-rows';

export type DeleteEphemeralChatroomStatus = 'deleted' | 'pending' | 'delete-failed';

export interface DeleteEphemeralChatroomResult {
  status: DeleteEphemeralChatroomStatus;
}

function conflict(message: string): ConvexError<{ code: string; message: string }> {
  return new ConvexError({ code: BACKEND_ERROR_CODES.CONFLICT, message });
}

/**
 * Remove the setup, the preset selection, the primary selection and every
 * workspace row. The copied preset selection goes with these facts: the room
 * is deleted here, or kept completed on completion with no workspace left, so
 * the row could never resolve again.
 */
export async function deleteEphemeralChatroomFacts(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<void> {
  const setup = await ctx.db
    .query('chatroom_ephemeralSetups')
    .withIndex('by_chatroomId', (q) => q.eq('chatroomId', chatroomId))
    .first();
  if (setup !== null) await ctx.db.delete('chatroom_ephemeralSetups', setup._id);
  await deletePresetSelectionsForChatroom(ctx, chatroomId);
  await deleteChatroomWorkspaceRows(ctx, chatroomId);
}

/** Remove the facts, then the room. Unchanged behaviour for the delete outcome. */
export async function deleteEphemeralChatroomRows(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<void> {
  await deleteEphemeralChatroomFacts(ctx, chatroomId);
  await ctx.db.delete('chatroom_rooms', chatroomId);
}

type CleanupFacts = Pick<
  Doc<'chatroom_ephemeralSetups'>,
  'copyCompletedAt' | 'copyHostId' | 'staleCopyHostIds' | 'startRequestId'
>;

/**
 * Every host that may hold a copied folder for this setup, in cleanup order.
 * The current copy host and claimed request host come first, then hosts whose
 * earlier copy a retry discarded. Duplicates are removed.
 */
export async function cleanupHostsFor(
  ctx: Pick<MutationCtx, 'db'>,
  setup: CleanupFacts
): Promise<string[]> {
  const hosts: string[] = [];
  const add = (host: string | undefined): void => {
    if (host !== undefined && !hosts.includes(host)) hosts.push(host);
  };
  add(setup.copyHostId);
  if (setup.startRequestId !== undefined) {
    const request = await ctx.db.get('chatroom_ephemeralStartRequests', setup.startRequestId);
    add(request?.hostId);
  }
  for (const host of setup.staleCopyHostIds ?? []) add(host);
  return hosts;
}

/** True when a host copied a workspace or claimed the setup, so host cleanup is required. */
export async function needsHostCleanup(
  ctx: Pick<MutationCtx, 'db'>,
  setup: CleanupFacts
): Promise<boolean> {
  if (setup.copyCompletedAt !== undefined || setup.copyHostId !== undefined) return true;
  if ((setup.staleCopyHostIds ?? []).length > 0) return true;
  return (await cleanupHostsFor(ctx, setup)).length > 0;
}

/**
 * Queue host cleanup for every recorded host and record what the ack must do.
 * The first host claims first; each acknowledgement moves to the next host
 * until every copied folder is gone.
 */
export async function requestEphemeralCleanup(
  ctx: MutationCtx,
  input: {
    setupId: Id<'chatroom_ephemeralSetups'>;
    kind: EphemeralCleanupKind;
    hostIds: readonly string[];
    now: number;
  }
): Promise<void> {
  const [hostId, ...remainingHostIds] = input.hostIds;
  await ctx.db.patch('chatroom_ephemeralSetups', input.setupId, {
    deleteState: 'requested',
    cleanupKind: input.kind,
    deleteRequestedAt: input.now,
    deleteHostId: hostId,
    remainingCleanupHostIds: remainingHostIds.length > 0 ? remainingHostIds : undefined,
    deleteLeaseExpiresAt: undefined,
    deleteAttemptCount: 0,
    deleteError: undefined,
    updatedAt: input.now,
  });
}

/** Reset a failed cleanup for one explicit retry. Keeps its host and cleanup kind. */
export async function requeueEphemeralCleanup(
  ctx: MutationCtx,
  setup: Pick<Doc<'chatroom_ephemeralSetups'>, '_id'>,
  now: number
): Promise<void> {
  await ctx.db.patch('chatroom_ephemeralSetups', setup._id, {
    deleteState: 'requested',
    deleteRequestedAt: now,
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
  // Stored `cleanupKind` value for a completed room; rename needs a migration.
  if (setup.cleanupKind === 'archive') {
    throw conflict('This completed chatroom only retries its workspace cleanup');
  }

  if (setup.deleteState === 'requested' || setup.deleteState === 'claimed') {
    return { status: 'pending' };
  }
  if (setup.deleteState === 'failed') {
    await requeueEphemeralCleanup(ctx, setup, input.now);
    return { status: 'pending' };
  }

  if (!(await needsHostCleanup(ctx, setup))) {
    await deleteEphemeralChatroomRows(ctx, input.chatroomId);
    return { status: 'deleted' };
  }

  await requestEphemeralCleanup(ctx, {
    setupId: setup._id,
    kind: 'delete',
    hostIds: await cleanupHostsFor(ctx, setup),
    now: input.now,
  });
  return { status: 'pending' };
}
