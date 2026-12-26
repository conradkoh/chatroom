/**
 * Resolve one addressed chatroom id to the main chatroom that acts as its
 * parent.
 *
 * The palette read, the dialog read and the create call address the open
 * chatroom id. An owned main chatroom resolves to itself. An owned ephemeral
 * chatroom resolves to its stored main parent, so a child created inside a
 * child is a sibling. No missing, foreign, or nested row resolves.
 */

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { isMainChatroom, normalizeChatroomType } from '../../entities/chatroom';

type DbCtx = QueryCtx | MutationCtx;

/** The room fields the stored main-parent rule reads. */
type MainParentRoom = Pick<Doc<'chatroom_rooms'>, '_id' | 'type' | 'parentChatroomId'>;

/** The room id a room row resolves to before any ownership or parent-row check. */
export type MainParentTarget =
  { status: 'resolved'; chatroomId: Id<'chatroom_rooms'> } | { status: 'unresolved' };

/**
 * Resolve one room row to the chatroom that acts as its main parent.
 *
 * A main room resolves to itself. An ephemeral room resolves to its stored
 * parent id. Any other room does not resolve.
 */
export function resolveMainParentTarget(room: MainParentRoom): MainParentTarget {
  const kind = normalizeChatroomType(room.type);
  if (kind === 'main') return { status: 'resolved', chatroomId: room._id };
  if (kind === 'ephemeral' && room.parentChatroomId !== undefined) {
    return { status: 'resolved', chatroomId: room.parentChatroomId };
  }
  return { status: 'unresolved' };
}

/** Status a caller reads after resolving an addressed chatroom id to its parent. */
export type MainParentLookup =
  | { status: 'resolved'; parent: Doc<'chatroom_rooms'> }
  | { status: 'missing' } // the addressed row or the stored parent row does not exist
  | { status: 'not-owned' } // the addressed row or the stored parent row has another owner
  | { status: 'no-main-parent' }; // the ephemeral row has no parent id, or its parent is not main

type OwnedRoomLookup =
  | { status: 'missing' }
  | { status: 'not-owned' }
  | { status: 'owned'; room: Doc<'chatroom_rooms'> };

/** Read one chatroom row and confirm the caller owns it. */
async function loadOwnedRoom(
  ctx: DbCtx,
  userId: Id<'users'>,
  chatroomId: Id<'chatroom_rooms'>
): Promise<OwnedRoomLookup> {
  const room = await ctx.db.get('chatroom_rooms', chatroomId);
  if (room === null) return { status: 'missing' };
  if (room.ownerId !== userId) return { status: 'not-owned' };
  return { status: 'owned', room };
}

/** Resolve one stored main parent row and confirm the caller owns it. */
async function loadMainParent(
  ctx: DbCtx,
  userId: Id<'users'>,
  targetChatroomId: Id<'chatroom_rooms'>
): Promise<MainParentLookup> {
  const parent = await loadOwnedRoom(ctx, userId, targetChatroomId);
  if (parent.status !== 'owned') return parent;
  return isMainChatroom(parent.room)
    ? { status: 'resolved', parent: parent.room }
    : { status: 'no-main-parent' };
}

/**
 * Resolve the chatroom a caller addresses to the main chatroom that acts as a
 * parent. An owned main chatroom resolves to itself; an owned ephemeral
 * chatroom resolves to its stored main parent. No other row resolves.
 */
export async function resolveMainParentChatroom(
  ctx: DbCtx,
  input: { userId: Id<'users'>; chatroomId: Id<'chatroom_rooms'> }
): Promise<MainParentLookup> {
  const addressed = await loadOwnedRoom(ctx, input.userId, input.chatroomId);
  if (addressed.status !== 'owned') return addressed;
  const target = resolveMainParentTarget(addressed.room);
  if (target.status === 'unresolved') return { status: 'no-main-parent' };
  if (target.chatroomId === addressed.room._id) {
    return { status: 'resolved', parent: addressed.room };
  }
  return await loadMainParent(ctx, input.userId, target.chatroomId);
}
