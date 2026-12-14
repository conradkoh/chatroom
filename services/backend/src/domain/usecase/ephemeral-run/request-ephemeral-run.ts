/**
 * Arm one pending ephemeral run on an existing child.
 *
 * The caller resolves the phase first. A ready child dispatches at once; a
 * preparing or starting child waits for the ready transition. The stored
 * marker is the exactly-once guard, so a repeat request never arms twice.
 */

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { deriveEphemeralPhase } from '../../entities/chatroom';
import type { EphemeralSetupPhase } from '../../entities/chatroom';
import { isEphemeralRunTargetPhase } from '../../entities/ephemeral-run';
import { classifyBacklogItemAttachment } from '../backlog/attached-backlog-items';

type DbCtx = QueryCtx | MutationCtx;

export type RequestEphemeralRunResult =
  | { status: 'requested' }
  | {
      status: 'already-sent';
      messageId?: Id<'chatroom_messages'> | Id<'chatroom_messageQueue'>;
    }
  | { status: 'rejected'; reason: 'item-unavailable' | 'pending-run' | 'phase' };

/** Derive the child's phase from its current request and setup facts. */
export async function resolveEphemeralPhase(
  ctx: DbCtx,
  setup: Doc<'chatroom_ephemeralSetups'>
): Promise<EphemeralSetupPhase> {
  const request =
    setup.startRequestId === undefined
      ? null
      : await ctx.db.get('chatroom_ephemeralStartRequests', setup.startRequestId);
  return deriveEphemeralPhase({
    requestStatus: request?.status,
    copyCompletedAt: setup.copyCompletedAt,
    machineId: setup.machineId,
    deleteState: setup.deleteState,
  });
}

/**
 * Arm one run. Rules, in order:
 * 1. The item must still attach to the parent chatroom.
 * 2. The same item already dispatched answers `already-sent`.
 * 3. The same item already pending answers `requested` and writes nothing.
 * 4. A different item pending refuses the request.
 * 5. A non-target phase refuses the request.
 */
// fallow-ignore-next-line complexity
export async function requestEphemeralRun(
  ctx: MutationCtx,
  input: {
    setup: Doc<'chatroom_ephemeralSetups'>;
    backlogItemId: Id<'chatroom_backlog'>;
    phase: EphemeralSetupPhase;
    now: number;
  }
): Promise<RequestEphemeralRunResult> {
  const attachment = await classifyBacklogItemAttachment(
    ctx,
    input.setup.parentChatroomId,
    input.backlogItemId
  );
  if (attachment.status !== 'ok') {
    return { status: 'rejected', reason: 'item-unavailable' };
  }

  const sameItem = input.setup.runBacklogItemId === input.backlogItemId;
  if (sameItem && input.setup.runDispatchedAt !== undefined) {
    return {
      status: 'already-sent',
      ...(input.setup.runMessageId === undefined ? {} : { messageId: input.setup.runMessageId }),
    };
  }
  if (sameItem && input.setup.runRequestedAt !== undefined) {
    return { status: 'requested' };
  }
  if (input.setup.runRequestedAt !== undefined) {
    return { status: 'rejected', reason: 'pending-run' };
  }
  if (!isEphemeralRunTargetPhase(input.phase)) {
    return { status: 'rejected', reason: 'phase' };
  }

  await ctx.db.patch('chatroom_ephemeralSetups', input.setup._id, {
    runBacklogItemId: input.backlogItemId,
    runRequestedAt: input.now,
    runDispatchedAt: undefined,
    runMessageId: undefined,
    runSkippedAt: undefined,
    runSkipReason: undefined,
    updatedAt: input.now,
  });
  return { status: 'requested' };
}
