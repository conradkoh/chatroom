/**
 * Dispatch one pending ephemeral run.
 *
 * This is the one mutation body that settles a run. It guards on the pending
 * marker, starts inherited agents, writes one user message with the backlog
 * item, and clears the marker in the same transaction. A repeat call, a repeat
 * `complete`, a retry or a sweep rescue all observe the cleared marker and send
 * nothing. A failed guard stores a skip reason and clears the marker too.
 */

import { startInheritedAgents, type StartInheritedAgentsResult } from './start-inherited-agents';
import { internal } from '../../../../convex/_generated/api';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import type { EphemeralSetupPhase } from '../../entities/chatroom';
import { EPHEMERAL_RUN_MESSAGE, type EphemeralRunSkipReason } from '../../entities/ephemeral-run';
import { classifyBacklogItemAttachment } from '../backlog/attached-backlog-items';
import { getEphemeralSetup } from '../chatroom/ephemeral-eligibility';
import { resolveEphemeralPhase } from '../chatroom/resolve-ephemeral-phase';
import { sendAutomatedUserMessage } from '../chatroom/send-automated-user-message';

export type DispatchEphemeralRunResult =
  | { status: 'no-setup' }
  | { status: 'no-pending-run' }
  | { status: 'not-ready'; phase: EphemeralSetupPhase }
  | { status: 'skipped'; reason: EphemeralRunSkipReason }
  | {
      status: 'dispatched';
      messageId: Id<'chatroom_messages'> | Id<'chatroom_messageQueue'>;
      startedRoles: StartInheritedAgentsResult['started'];
      skippedRoles: StartInheritedAgentsResult['skipped'];
    };

/** Settle a pending run without sending, and clear the marker. */
async function skipRun(
  ctx: MutationCtx,
  setupId: Id<'chatroom_ephemeralSetups'>,
  reason: EphemeralRunSkipReason,
  now: number
): Promise<void> {
  await ctx.db.patch('chatroom_ephemeralSetups', setupId, {
    runRequestedAt: undefined,
    runSkippedAt: now,
    runSkipReason: reason,
    updatedAt: now,
  });
}

/** Dispatch the run once. Every early return leaves the marker untouched. */
// fallow-ignore-next-line complexity
export async function dispatchEphemeralRun(
  ctx: MutationCtx,
  input: { chatroomId: Id<'chatroom_rooms'> }
): Promise<DispatchEphemeralRunResult> {
  const setup = await getEphemeralSetup(ctx, input.chatroomId);
  if (setup === null) return { status: 'no-setup' };
  if (setup.runRequestedAt === undefined || setup.runBacklogItemId === undefined) {
    return { status: 'no-pending-run' };
  }

  const phase = await resolveEphemeralPhase(ctx, setup);
  if (phase !== 'ready') return { status: 'not-ready', phase };

  const now = Date.now();
  const chatroom = await ctx.db.get('chatroom_rooms', input.chatroomId);
  if (chatroom === null || chatroom.status !== 'active' || setup.deleteState !== undefined) {
    await skipRun(ctx, setup._id, 'chatroom-not-active', now);
    return { status: 'skipped', reason: 'chatroom-not-active' };
  }

  const attachment = await classifyBacklogItemAttachment(
    ctx,
    setup.parentChatroomId,
    setup.runBacklogItemId
  );
  if (attachment.status !== 'ok') {
    await skipRun(ctx, setup._id, 'item-unavailable', now);
    return { status: 'skipped', reason: 'item-unavailable' };
  }

  const sent = await sendAutomatedUserMessage(ctx, {
    chatroomId: input.chatroomId,
    content: EPHEMERAL_RUN_MESSAGE,
    sourcePlatform: 'ephemeral-run',
    attachedBacklogItemIds: [setup.runBacklogItemId],
    startInNewSession: true,
    userId: chatroom.ownerId,
  });
  if (!sent.ok) {
    await skipRun(ctx, setup._id, 'chatroom-not-active', now);
    return { status: 'skipped', reason: 'chatroom-not-active' };
  }

  const agents = await startInheritedAgents(ctx, {
    childChatroomId: input.chatroomId,
    parentChatroomId: setup.parentChatroomId,
    ownerId: chatroom.ownerId,
  });

  await ctx.db.patch('chatroom_ephemeralSetups', setup._id, {
    runRequestedAt: undefined,
    runDispatchedAt: now,
    runMessageId: sent.messageId,
    updatedAt: now,
  });
  await ctx.scheduler.runAfter(0, internal.agents.startNonRunningAgentsForChatroom, {
    chatroomId: input.chatroomId,
  });

  return {
    status: 'dispatched',
    messageId: sent.messageId,
    startedRoles: agents.started,
    skippedRoles: agents.skipped,
  };
}
