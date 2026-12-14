/**
 * Use Case: List Owned Ephemeral Children
 *
 * Every ephemeral child the user owns, newest first, each carrying its parent
 * id. The read finds children of a deleted parent, so `missingParent` can still
 * reach a surface that offers delete.
 */
import { isMissingParent } from './delete-ephemeral-chatroom';
import { readEphemeralChild } from './ephemeral-child';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { QueryCtx } from '../../../../convex/_generated/server';

type ChildRoom = Doc<'chatroom_rooms'> & { parentChatroomId: Id<'chatroom_rooms'> };

/** A child keeps a parent id. A malformed row without one cannot be grouped. */
function hasParent(room: Doc<'chatroom_rooms'>): room is ChildRoom {
  return room.parentChatroomId !== undefined;
}

export async function listOwnedEphemeralChildren(ctx: QueryCtx, userId: Id<'users'>) {
  const rooms = await ctx.db
    .query('chatroom_rooms')
    .withIndex('by_ownerId', (q) => q.eq('ownerId', userId))
    .collect();

  const children = rooms.filter(hasParent);
  // Newest first, matching listEphemeralChildren inside one parent.
  children.sort((a, b) => b._creationTime - a._creationTime || (a._id < b._id ? -1 : 1));

  const parentIds = [...new Set(children.map((child) => child.parentChatroomId))];
  const missingParentById = new Map(
    await Promise.all(
      parentIds.map(async (parentId) => [parentId, await isMissingParent(ctx, parentId)] as const)
    )
  );

  return await Promise.all(
    children.map(async (child) => ({
      ...(await readEphemeralChild(ctx, {
        userId,
        child,
        missingParent: missingParentById.get(child.parentChatroomId) ?? true,
      })),
      parentChatroomId: child.parentChatroomId,
    }))
  );
}
