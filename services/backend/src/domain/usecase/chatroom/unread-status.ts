/**
 * Unread Status Tracking
 *
 * Maintains per-user per-chatroom unread flags that are updated on write
 * (message insert, cursor update) instead of computed on read.
 *
 * This eliminates the N+1 message scan pattern in listUnreadStatus.
 *
 * The owner's row records the handoff notification state:
 * - `hasPendingHandoff: true`: handoff written with work remaining; wait for an empty work queue.
 * - `hasUnread: true, hasUnreadHandoff: true`: completed handoff; notify now.
 * - `hasUnread: false` with no pending handoff: read; nothing to notify.
 *
 * A read action clears `hasUnread` and `hasUnreadHandoff` only. It keeps
 * `hasPendingHandoff`, so a read room still resolves its undelivered handoff.
 *
 * Each completed handoff-to-user also advances `handoffEventAt`, the per-chatroom
 * event marker the client compares with page start. The marker strictly increases
 * and a read action never clears it.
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

/**
 * Returns the next handoff event marker. Strictly increases so two completed
 * handoffs in one millisecond produce two distinct events.
 */
function nextHandoffEventAt(existing: Doc<'chatroom_unreadStatus'> | null): number {
  return Math.max(Date.now(), (existing?.handoffEventAt ?? 0) + 1);
}

/** Writes one completed handoff-to-user event: sets the indicator and advances the marker. */
async function writeCompletedHandoffEvent(
  ctx: MutationCtx,
  existing: Doc<'chatroom_unreadStatus'>
): Promise<void> {
  await ctx.db.patch('chatroom_unreadStatus', existing._id, {
    hasUnread: true,
    hasUnreadHandoff: true,
    hasPendingHandoff: false,
    handoffEventAt: nextHandoffEventAt(existing),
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

/** Loads the owner's unread row with a pending handoff, or null when none is pending. */
async function findPendingHandoffRow(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<Doc<'chatroom_unreadStatus'> | null> {
  const room = await ctx.db.get('chatroom_rooms', chatroomId);
  if (room === null) return null;
  const existing = await findUnreadStatus(ctx, chatroomId, room.ownerId);
  if (existing?.hasPendingHandoff !== true) return null;
  return existing;
}

/**
 * Resolves the owner's pending handoff-to-user when the work queue is empty.
 * Call after every write that can empty the work queue. A call without a pending
 * handoff, or with remaining work, writes nothing.
 */
export async function resolvePendingHandoffIfQueueEmpty(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<boolean> {
  const existing = await findPendingHandoffRow(ctx, chatroomId);
  if (existing === null) return false;
  const { isWorkQueueEmpty } = await getChatroomQueueState(ctx, chatroomId);
  if (!isWorkQueueEmpty) return false;
  await writeCompletedHandoffEvent(ctx, existing);
  return true;
}

/**
 * Clear unread status for a chatroom when the user marks it as read.
 * Keeps `hasPendingHandoff` and `handoffEventAt`: a read action never cancels
 * an undelivered handoff.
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
