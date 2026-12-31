// fallow-ignore-file code-duplication
// The dispatch mirrors dispatch-ephemeral-run.ts guard for guard. The two flows
// stay separate so each owns its stored fields and skip reasons.

/**
 * Dispatch one pending ephemeral first message.
 *
 * This is the one mutation body that settles the stored first message. It
 * guards on the pending marker, checks `ready`, writes one user message with
 * the stored text, starts inherited agents, and clears the marker and content
 * in the same transaction. A repeat call, a repeat `complete`, a retry and a
 * sweep rescue all observe the cleared marker and send nothing. A failed guard
 * stores a skip reason and clears the marker too.
 */

import { startInheritedAgents, type StartInheritedAgentsResult } from './start-inherited-agents';
import { internal } from '../../../../convex/_generated/api';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import type { EphemeralSetupPhase } from '../../entities/chatroom';
import {
  pendingFirstMessageOf,
  type EphemeralFirstMessageSkipReason,
} from '../../entities/ephemeral-first-message';
import { getEphemeralSetup } from '../chatroom/ephemeral-eligibility';
import { resolveEphemeralPhase } from '../chatroom/resolve-ephemeral-phase';
import { sendAutomatedUserMessage } from '../chatroom/send-automated-user-message';

export type DispatchEphemeralFirstMessageResult =
  // A missing setup row reports the same status as a cleared marker: neither
  // child has a first message to settle.
  | { status: 'no-pending-first-message' }
  | { status: 'not-ready'; phase: EphemeralSetupPhase }
  | { status: 'skipped'; reason: EphemeralFirstMessageSkipReason }
  | {
      status: 'dispatched';
      messageId: Id<'chatroom_messages'> | Id<'chatroom_messageQueue'>;
      startedRoles: StartInheritedAgentsResult['started'];
      skippedRoles: StartInheritedAgentsResult['skipped'];
    };

/** Settle a pending first message without sending, and clear the marker and content. */
async function skipFirstMessage(
  ctx: MutationCtx,
  setupId: Id<'chatroom_ephemeralSetups'>,
  reason: EphemeralFirstMessageSkipReason,
  now: number
): Promise<void> {
  await ctx.db.patch('chatroom_ephemeralSetups', setupId, {
    firstMessageRequestedAt: undefined,
    firstMessageContent: undefined,
    firstMessageCodesketches: undefined,
    firstMessageSkippedAt: now,
    firstMessageSkipReason: reason,
    updatedAt: now,
  });
}

/** Dispatch the first message once. Every early return leaves the marker untouched. */
// fallow-ignore-next-line complexity
export async function dispatchEphemeralFirstMessage(
  ctx: MutationCtx,
  input: { chatroomId: Id<'chatroom_rooms'> }
): Promise<DispatchEphemeralFirstMessageResult> {
  const setup = await getEphemeralSetup(ctx, input.chatroomId);
  if (setup === null) return { status: 'no-pending-first-message' };
  const pending = pendingFirstMessageOf(setup);
  if (pending === null) return { status: 'no-pending-first-message' };

  const phase = await resolveEphemeralPhase(ctx, setup);
  if (phase !== 'ready') return { status: 'not-ready', phase };

  const now = Date.now();
  const chatroom = await ctx.db.get('chatroom_rooms', input.chatroomId);
  if (chatroom === null || chatroom.status !== 'active' || setup.deleteState !== undefined) {
    await skipFirstMessage(ctx, setup._id, 'chatroom-not-active', now);
    return { status: 'skipped', reason: 'chatroom-not-active' };
  }

  const sent = await sendAutomatedUserMessage(ctx, {
    chatroomId: input.chatroomId,
    content: pending.content,
    sourcePlatform: 'ephemeral-first-message',
    startInNewSession: true,
    userId: chatroom.ownerId,
    ...(pending.attachedCodesketches?.length
      ? { attachedCodesketches: pending.attachedCodesketches }
      : {}),
  });
  if (!sent.ok) {
    await skipFirstMessage(ctx, setup._id, 'chatroom-not-active', now);
    return { status: 'skipped', reason: 'chatroom-not-active' };
  }

  const agents = await startInheritedAgents(ctx, {
    childChatroomId: input.chatroomId,
    parentChatroomId: setup.parentChatroomId,
    ownerId: chatroom.ownerId,
  });

  await ctx.db.patch('chatroom_ephemeralSetups', setup._id, {
    firstMessageRequestedAt: undefined,
    firstMessageContent: undefined,
    firstMessageCodesketches: undefined,
    firstMessageDispatchedAt: now,
    firstMessageMessageId: sent.messageId,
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
