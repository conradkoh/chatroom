/**
 * Use Case: List Owned Ephemeral Children
 *
 * Every ephemeral child the user owns, newest first, each carrying its parent
 * id. The read finds children of a deleted parent, so `missingParent` can still
 * reach a surface that offers delete.
 */
import { isMissingParent } from './delete-ephemeral-chatroom';
import { readEphemeralChild, type ListedEphemeralChild } from './ephemeral-child';
import { listOwnedChatrooms } from './list-owned-chatrooms';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { QueryCtx } from '../../../../convex/_generated/server';

/** A child row names its parent. Only that id lets the listing group the row. */
type ChildRoom = Doc<'chatroom_rooms'> & { parentChatroomId: Id<'chatroom_rooms'> };

/**
 * A child is a row that names its parent, even when written before `type`
 * existed. A row without a parent id cannot be grouped, so it is not listed.
 */
function hasParentId(room: Doc<'chatroom_rooms'>): room is ChildRoom {
  return room.parentChatroomId !== undefined;
}

export async function listOwnedEphemeralChildren(
  ctx: QueryCtx,
  userId: Id<'users'>
): Promise<ListedEphemeralChild[]> {
  const rooms = await listOwnedChatrooms(ctx, userId);
  const children = rooms.filter(hasParentId);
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
