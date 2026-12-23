/**
 * Unread Status Tracking
 *
 * Maintains per-user per-chatroom unread flags that are updated on write
 * (message insert, cursor update) instead of computed on read.
 *
 * This eliminates the N+1 message scan pattern in listUnreadStatus.
 *
 * The handoff notification has three states on the owner's row:
 * - `hasUnread: true, hasUnreadHandoff: true`: notify now.
 * - `hasUnread: true, hasPendingHandoff: true`: handoff written, wait for an empty work queue.
 * - `hasUnread: false`: read; nothing to notify.
 */

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';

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
 * Mark a chatroom as having unread messages for its owner.
 * Called when a new displayable message is inserted.
 *
 * @param isHandoff - True if the message is a handoff-to-user message
 */
export async function markChatroomUnread(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  ownerId: string,
  isHandoff: boolean
): Promise<void> {
  const existing = await findUnreadStatus(ctx, chatroomId, ownerId);

  if (existing) {
    // Skip write if already in correct state (avoids unnecessary subscription invalidations).
    // A direct handoff flag also clears a pending handoff, so the pending flag is part of the guard.
    const isAlreadyMarked =
      existing.hasUnread &&
      (!isHandoff || (existing.hasUnreadHandoff && existing.hasPendingHandoff !== true));
    if (isAlreadyMarked) {
      return;
    }
    // A non-handoff message keeps any pending handoff: only read or resolution clears it.
    const update = isHandoff
      ? { hasUnread: true, hasUnreadHandoff: true, hasPendingHandoff: false }
      : { hasUnread: true };
    await ctx.db.patch('chatroom_unreadStatus', existing._id, update);
  } else {
    await ctx.db.insert('chatroom_unreadStatus', {
      chatroomId,
      userId: ownerId,
      hasUnread: true,
      hasUnreadHandoff: isHandoff,
      hasPendingHandoff: false,
    });
  }
}

/**
 * Record a handoff-to-user that waits for the work queue to empty before it
 * notifies the owner. The completion projection resolves the marker.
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
 * Resolve a pending handoff notification into an unread handoff flag.
 * Returns true only when the row was unread and held a pending handoff.
 */
export async function flagUnreadHandoffIfPending(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  ownerId: string
): Promise<boolean> {
  const existing = await findUnreadStatus(ctx, chatroomId, ownerId);

  if (!existing || !existing.hasUnread || existing.hasPendingHandoff !== true) {
    return false;
  }

  await ctx.db.patch('chatroom_unreadStatus', existing._id, {
    hasUnreadHandoff: true,
    hasPendingHandoff: false,
  });
  return true;
}

/**
 * Clear unread status for a chatroom when the user marks it as read.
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
      hasPendingHandoff: false,
    });
  }
}
