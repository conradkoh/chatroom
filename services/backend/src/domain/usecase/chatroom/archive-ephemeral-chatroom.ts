/**
 * Archive one ephemeral chatroom and retire its machine.
 *
 * Archive is immediate: the room is marked `completed` in the caller's
 * transaction, so the owner is never blocked by an offline host. The machine,
 * its container and the copied workspace are removed by the existing
 * host-pulled delete queue, with the recorded `cleanupKind: archive` telling
 * the acknowledgement to keep the completed room.
 *
 * Order is the invariant: stop the agents and the command runs while the
 * workspace rows still exist, cancel a live start, archive the room, then
 * either finish locally or queue the host cleanup.
 *
 * A late start result cannot revive the child: `cancelEphemeralStart` makes the
 * request terminal, and the late-write guards ignore an archived room.
 */

import { ConvexError } from 'convex/values';

import { requireOwnedChatroom } from './create-ephemeral-chatroom';
import {
  deleteEphemeralChatroomFacts,
  deleteSetupMachine,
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

export interface ArchiveEphemeralChatroomInput {
  userId: Id<'users'>;
  chatroomId: Id<'chatroom_rooms'>;
  now: number;
}

export interface ArchiveEphemeralChatroomResult {
  cleanup: 'requested' | 'finished';
}

function conflict(message: string): ConvexError<{ code: string; message: string }> {
  return new ConvexError({ code: BACKEND_ERROR_CODES.CONFLICT, message });
}

/** Require one owned ephemeral chatroom, with no setup read yet. */
async function requireOwnedChild(
  ctx: MutationCtx,
  userId: Id<'users'>,
  chatroomId: Id<'chatroom_rooms'>
): Promise<Doc<'chatroom_rooms'>> {
  const chatroom = await requireOwnedChatroom(ctx, userId, chatroomId);
  if (isMainChatroom(chatroom)) throw conflict('The chatroom is not ephemeral');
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
 * Archive one ephemeral child. A repeat call on an archived room changes
 * nothing. A cleanup that is already queued or running is not queued twice.
 */
// fallow-ignore-next-line complexity
export async function archiveEphemeralChatroom(
  ctx: MutationCtx,
  input: ArchiveEphemeralChatroomInput
): Promise<ArchiveEphemeralChatroomResult> {
  // Read the room before the setup: a finished cleanup removes the setup row,
  // and a later archive of the kept room must still succeed.
  const chatroom = await requireOwnedChild(ctx, input.userId, input.chatroomId);
  if (chatroom.status === 'completed') return { cleanup: 'finished' };
  const setup = await requireChildSetup(ctx, input.chatroomId);
  if (setup.deleteState !== undefined) {
    throw conflict('A cleanup is already in progress for this chatroom');
  }

  // 1. Stop the agents and command runs while the machine and workspace rows exist.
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

  // 3. Learn the machine the host built, even when only the request recorded it.
  const machineId = setup.machineId ?? request?.machineId;
  const effectiveSetup = machineId === undefined ? setup : { ...setup, machineId };

  // 4. Archive at once. This write does not depend on the host.
  await ctx.db.patch('chatroom_rooms', input.chatroomId, { status: 'completed' });

  // 5. Finish locally when no host work ever existed.
  if (!(await needsHostCleanup(ctx, effectiveSetup))) {
    await deleteSetupMachine(ctx, { userId: input.userId, machineId });
    await deleteEphemeralChatroomFacts(ctx, input.chatroomId);
    return { cleanup: 'finished' };
  }

  await ctx.db.patch('chatroom_ephemeralSetups', setup._id, {
    ...(machineId === undefined ? {} : { machineId }),
    updatedAt: input.now,
  });
  await requestEphemeralCleanup(ctx, {
    setupId: setup._id,
    kind: 'archive',
    hostId: request?.hostId,
    now: input.now,
  });
  return { cleanup: 'requested' };
}

/**
 * Queue one explicit retry of an archived child's failed machine cleanup. The
 * room stays archived and the recorded cleanup kind is kept.
 */
// fallow-ignore-next-line complexity
export async function retryArchiveCleanup(
  ctx: MutationCtx,
  input: { userId: Id<'users'>; chatroomId: Id<'chatroom_rooms'>; now: number }
): Promise<{ status: 'pending' }> {
  const chatroom = await requireOwnedChild(ctx, input.userId, input.chatroomId);
  if (chatroom.status !== 'completed') {
    throw conflict('This chatroom is not archived; retry the delete instead');
  }
  const setup = await requireChildSetup(ctx, input.chatroomId);
  if (setup.deleteState === 'requested' || setup.deleteState === 'claimed') {
    return { status: 'pending' };
  }
  if (setup.deleteState !== 'failed') {
    throw conflict('This chatroom has no machine cleanup to retry');
  }
  await requeueEphemeralCleanup(ctx, setup, input.now);
  return { status: 'pending' };
}
