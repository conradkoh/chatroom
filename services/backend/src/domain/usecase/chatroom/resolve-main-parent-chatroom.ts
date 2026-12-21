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
import { isMainChatroom } from '../../entities/chatroom';

type DbCtx = QueryCtx | MutationCtx;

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

/** Resolve the stored main parent of one owned non-main room. */
async function resolveStoredMainParent(
  ctx: DbCtx,
  userId: Id<'users'>,
  room: Doc<'chatroom_rooms'>
): Promise<MainParentLookup> {
  const parentChatroomId = room.parentChatroomId;
  if (parentChatroomId === undefined) return { status: 'no-main-parent' };
  const parent = await loadOwnedRoom(ctx, userId, parentChatroomId);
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
  if (isMainChatroom(addressed.room)) return { status: 'resolved', parent: addressed.room };
  return await resolveStoredMainParent(ctx, input.userId, addressed.room);
}
