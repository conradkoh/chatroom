/**
 * Complete one ephemeral chatroom and retire its copied workspace.
 *
 * Completion is immediate: the room is marked `completed` in the caller's
 * transaction, so the owner is never blocked by an offline host. The copied
 * workspace is removed by the existing host-pulled delete queue, with the
 * recorded `cleanupKind: archive` telling the acknowledgement to keep the
 * completed room.
 *
 * Order is the invariant: stop the agents and the command runs while the
 * workspace rows still exist, cancel a live start, complete the room, then
 * either finish locally or queue the host cleanup.
 *
 * A late start result cannot revive the child: `cancelEphemeralStart` makes the
 * request terminal, and the late-write guards ignore a completed room.
 */

import { ConvexError } from 'convex/values';

import { requireOwnedChatroom } from './create-ephemeral-chatroom';
import {
  cleanupHostsFor,
  deleteEphemeralChatroomFacts,
  needsHostCleanup,
  requestEphemeralCleanup,
  requeueEphemeralCleanup,
} from './delete-ephemeral-chatroom';
import { getEphemeralSetup } from './ephemeral-eligibility';
import { BACKEND_ERROR_CODES } from '../../../../config/errorCodes';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { isMainChatroom } from '../../entities/chatroom';
import { requestChatroomAgentOperation } from '../agent/request-chatroom-agent-operation';
import { stopAllCommandRunsForChatroom } from '../commands/stop-all-command-runs-for-chatroom';
import { cancelEphemeralStart } from '../ephemeral-start/host';

export interface CompleteEphemeralChatroomInput {
  userId: Id<'users'>;
  chatroomId: Id<'chatroom_rooms'>;
  now: number;
}

export interface CompleteEphemeralChatroomResult {
  cleanup: 'requested' | 'finished';
}

function conflict(message: string): ConvexError<{ code: string; message: string }> {
  return new ConvexError({ code: BACKEND_ERROR_CODES.CONFLICT, message });
}

function notEphemeral(): ConvexError<{ code: string; message: string }> {
  return new ConvexError({
    code: BACKEND_ERROR_CODES.CHATROOM_NOT_EPHEMERAL,
    message: 'The chatroom is not ephemeral',
  });
}

/** Require one owned ephemeral chatroom, with no setup read yet. */
async function requireOwnedChild(
  ctx: MutationCtx,
  userId: Id<'users'>,
  chatroomId: Id<'chatroom_rooms'>
): Promise<Doc<'chatroom_rooms'>> {
  const chatroom = await requireOwnedChatroom(ctx, userId, chatroomId);
  if (isMainChatroom(chatroom)) throw notEphemeral();
  return chatroom;
}

/** Require the setup row for one owned ephemeral chatroom. */
async function requireChildSetup(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<Doc<'chatroom_ephemeralSetups'>> {
  const setup = await getEphemeralSetup(ctx, chatroomId);
  if (setup === null) throw conflict('The ephemeral chatroom has no setup record');
  return setup;
}

/**
 * Complete one active ephemeral child. A cleanup that is already queued or
 * running is not queued twice. `chatrooms.complete` returns early for a
 * completed room, so this use case receives active rooms only.
 */
// fallow-ignore-next-line complexity
export async function completeEphemeralChatroom(
  ctx: MutationCtx,
  input: CompleteEphemeralChatroomInput
): Promise<CompleteEphemeralChatroomResult> {
  await requireOwnedChild(ctx, input.userId, input.chatroomId);
  const setup = await requireChildSetup(ctx, input.chatroomId);
  if (setup.deleteState !== undefined) {
    throw conflict('A cleanup is already in progress for this chatroom');
  }

  // 1. Stop the agents and command runs while the workspace rows exist.
  await requestChatroomAgentOperation(ctx, {
    chatroomId: input.chatroomId,
    operation: 'stop',
    requestedBy: input.userId,
  });
  await stopAllCommandRunsForChatroom(ctx, { chatroomId: input.chatroomId });

  // 2. Cancel a live start so no later result applies. Terminal requests ignore it.
  const request =
    setup.startRequestId === undefined
      ? null
      : await ctx.db.get('chatroom_ephemeralStartRequests', setup.startRequestId);
  if (request !== null) {
    await cancelEphemeralStart(ctx, {
      userId: input.userId,
      requestId: request._id,
      now: input.now,
    });
  }

  // 3. Complete at once. This write does not depend on the host.
  await ctx.db.patch('chatroom_rooms', input.chatroomId, { status: 'completed' });

  // 4. Finish locally when no host work ever existed.
  if (!(await needsHostCleanup(ctx, setup))) {
    await deleteEphemeralChatroomFacts(ctx, input.chatroomId);
    return { cleanup: 'finished' };
  }

  await requestEphemeralCleanup(ctx, {
    setupId: setup._id,
    // Stored `cleanupKind` value for a completed room; rename needs a migration.
    kind: 'archive',
    hostIds: await cleanupHostsFor(ctx, setup),
    now: input.now,
  });
  return { cleanup: 'requested' };
}

/**
 * Queue one explicit retry of a completed child's failed workspace cleanup. The
 * room stays completed and the recorded cleanup kind is kept.
 */
// fallow-ignore-next-line complexity
export async function retryCompletionCleanup(
  ctx: MutationCtx,
  input: { userId: Id<'users'>; chatroomId: Id<'chatroom_rooms'>; now: number }
): Promise<{ status: 'pending' }> {
  const chatroom = await requireOwnedChild(ctx, input.userId, input.chatroomId);
  if (chatroom.status !== 'completed') {
    throw conflict('This chatroom is not completed; retry the delete instead');
  }
  const setup = await requireChildSetup(ctx, input.chatroomId);
  if (setup.deleteState === 'requested' || setup.deleteState === 'claimed') {
    return { status: 'pending' };
  }
  if (setup.deleteState !== 'failed') {
    throw conflict('This chatroom has no workspace cleanup to retry');
  }
  await requeueEphemeralCleanup(ctx, setup, input.now);
  return { status: 'pending' };
}
