/**
 * Use Case: List Owned Chatrooms
 *
 * The chatrooms a user owns, their ordering, and the main-only filter the two
 * listing queries share. Ephemeral chatrooms belong to a parent and never
 * appear in a "which chatrooms do I have" list.
 */

import type { Id } from '../../../../convex/_generated/dataModel';
import type { QueryCtx } from '../../../../convex/_generated/server';
import { isMainChatroom } from '../../entities/chatroom';
import type { ChatroomType } from '../../entities/chatroom';

/**
 * All chatrooms owned by the user, in index order.
 */
export async function listOwnedChatrooms(ctx: QueryCtx, ownerId: Id<'users'>) {
  const rows = await ctx.db
    .query('chatroom_rooms')
    .withIndex('by_ownerId', (q) => q.eq('ownerId', ownerId))
    .collect();
  return rows;
}

/** Keep main chatrooms only. The ordering of the input is preserved. */
export function filterMainChatrooms<T extends { type?: ChatroomType | undefined }>(
  rooms: T[]
): T[] {
  return rooms.filter(isMainChatroom);
}

/**
 * Sorts chatrooms by last activity, most recent first. Falls back to creation time for chatrooms
 * that have no activity yet. Sorts in place and returns the same array.
 */
export function sortByLastActivity<T extends { lastActivityAt?: number; _creationTime: number }>(
  chatrooms: T[]
): T[] {
  return chatrooms.sort((a, b) => {
    const aTime = a.lastActivityAt ?? a._creationTime;
    const bTime = b.lastActivityAt ?? b._creationTime;
    return bTime - aTime;
  });
}
