/**
 * Unread Status Tracking
 *
 * Maintains per-user per-chatroom unread flags that are updated on write
 * (message insert, cursor update) instead of computed on read.
 *
 * This eliminates the N+1 message scan pattern in listUnreadStatus.
 *
 * The owner's row records the done notification state:
 * - `hasPendingHandoff: true`: handoff written with work remaining; wait for an empty work queue.
 * - `hasUnread: true, hasUnreadHandoff: true`: completed handoff-to-user; notify now.
 * - `handoffEventAt`: server time of the last done event, including agent work
 *   that empties the work queue with no handoff-to-user message.
 * - `hasUnread: false` with no pending handoff: read. The flags do not notify;
 *   a done event marker after page start still notifies.
 *
 * A done event is an agent action that leaves the chatroom with no current task
 * and no queued message (`isWorkQueueEmpty`). An owner action that empties the
 * work queue records no done event; it resolves a pending handoff only.
 *
 * A read action clears `hasUnread` and `hasUnreadHandoff` only. It keeps
 * `hasPendingHandoff` and `handoffEventAt`, so a read room still resolves its
 * undelivered handoff.
 *
 * `handoffEventAt` strictly increases and a read action never clears it.
 */

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { getChatroomQueueState } from '../task/chatroom-queue-state';

/** Loads the owner's unread row for one chatroom, or null when it is missing. */
async function findUnreadStatus(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  userId: string
): Promise<Doc<'chatroom_unreadStatus'> | null> {
  return await ctx.db
    .query('chatroom_unreadStatus')
    .withIndex('by_userId_chatroomId', (q) => q.eq('userId', userId).eq('chatroomId', chatroomId))
    .first();
}

/** Who caused a write that can empty the chatroom work queue. */
export type QueueEmptyCause = 'agent' | 'user';

/** Returns the next done event marker. Strictly increases so two done events in one millisecond stay distinct. */
function nextDoneEventAt(existing: Doc<'chatroom_unreadStatus'> | null): number {
  return Math.max(Date.now(), (existing?.handoffEventAt ?? 0) + 1);
}

/** Writes one completed handoff-to-user event: sets the indicator and advances the done marker. */
async function writeCompletedHandoffEvent(
  ctx: MutationCtx,
  existing: Doc<'chatroom_unreadStatus'>
): Promise<void> {
  await ctx.db.patch('chatroom_unreadStatus', existing._id, {
    hasUnread: true,
    hasUnreadHandoff: true,
    hasPendingHandoff: false,
    handoffEventAt: nextDoneEventAt(existing),
  });
}

/**
 * Advances the done marker for agent work that leaves the chatroom done with no
 * handoff-to-user message. Leaves `hasUnread`, `hasUnreadHandoff` and
 * `hasPendingHandoff` unchanged, and inserts the row when the owner has none.
 */
async function writeAgentDoneEvent(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  ownerId: string,
  existing: Doc<'chatroom_unreadStatus'> | null
): Promise<void> {
  if (existing) {
    await ctx.db.patch('chatroom_unreadStatus', existing._id, {
      handoffEventAt: nextDoneEventAt(existing),
    });
    return;
  }
  await ctx.db.insert('chatroom_unreadStatus', {
    chatroomId,
    userId: ownerId,
    hasUnread: false,
    hasUnreadHandoff: false,
    hasPendingHandoff: false,
    handoffEventAt: nextDoneEventAt(null),
  });
}

/**
 * Mark a chatroom as having unread messages for its owner.
 * Called when a new displayable message is inserted.
 *
 * @param isHandoff - True if the message completes a handoff-to-user event
 */
export async function markChatroomUnread(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  ownerId: string,
  isHandoff: boolean
): Promise<void> {
  const existing = await findUnreadStatus(ctx, chatroomId, ownerId);

  if (existing) {
    if (isHandoff) {
      // Each handoff-to-user is a new event, also when the row is already unread.
      await writeCompletedHandoffEvent(ctx, existing);
      return;
    }
    // Plain messages keep the guard. Only a read or a resolve clears the pending marker.
    if (existing.hasUnread) return;
    await ctx.db.patch('chatroom_unreadStatus', existing._id, { hasUnread: true });
    return;
  }

  await ctx.db.insert('chatroom_unreadStatus', {
    chatroomId,
    userId: ownerId,
    hasUnread: true,
    hasUnreadHandoff: isHandoff,
    hasPendingHandoff: false,
    ...(isHandoff ? { handoffEventAt: Date.now() } : {}),
  });
}

/**
 * Record a handoff-to-user that waits for the work queue to empty before it
 * notifies the owner. The queue-empty resolve turns the marker into a completed event.
 */
export async function markPendingHandoffNotification(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  ownerId: string
): Promise<void> {
  const existing = await findUnreadStatus(ctx, chatroomId, ownerId);

  if (existing) {
    if (existing.hasUnread && existing.hasPendingHandoff === true) {
      return;
    }
    await ctx.db.patch('chatroom_unreadStatus', existing._id, {
      hasUnread: true,
      hasPendingHandoff: true,
    });
    return;
  }

  await ctx.db.insert('chatroom_unreadStatus', {
    chatroomId,
    userId: ownerId,
    hasUnread: true,
    hasUnreadHandoff: false,
    hasPendingHandoff: true,
  });
}

/**
 * Records the chatroom's done event after a write that can empty the work queue.
 *
 * Call this after the write that removed the last current item. The call site
 * proves the removal; this function checks `isWorkQueueEmpty` after the write.
 *
 * - A pending handoff-to-user resolves to one completed handoff event on any cause.
 * - Without a pending handoff, only `'agent'` work records a done event. A `'user'`
 *   action (a delete or a force-complete) records nothing and writes no row.
 *
 * Returns true when the row was written.
 */
// fallow-ignore-next-line complexity
export async function recordDoneEventOnQueueEmpty(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  cause: QueueEmptyCause
): Promise<boolean> {
  const room = await ctx.db.get('chatroom_rooms', chatroomId);
  if (room === null) return false;
  const existing = await findUnreadStatus(ctx, chatroomId, room.ownerId);
  const pendingHandoffRow = existing?.hasPendingHandoff === true ? existing : null;
  if (pendingHandoffRow === null && cause === 'user') return false;
  const { isWorkQueueEmpty } = await getChatroomQueueState(ctx, chatroomId);
  if (!isWorkQueueEmpty) return false;
  if (pendingHandoffRow !== null) {
    await writeCompletedHandoffEvent(ctx, pendingHandoffRow);
  } else {
    await writeAgentDoneEvent(ctx, chatroomId, room.ownerId, existing);
  }
  return true;
}

/**
 * Clear unread status for a chatroom when the user marks it as read.
 * Keeps `hasPendingHandoff` and `handoffEventAt`: a read action never cancels
 * an undelivered handoff or the done marker.
 */
export async function clearChatroomUnread(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  userId: string
): Promise<void> {
  const existing = await findUnreadStatus(ctx, chatroomId, userId);

  if (existing) {
    await ctx.db.patch('chatroom_unreadStatus', existing._id, {
      hasUnread: false,
      hasUnreadHandoff: false,
    });
  }
}
