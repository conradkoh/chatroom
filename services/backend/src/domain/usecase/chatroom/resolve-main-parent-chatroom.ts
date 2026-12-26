/**
 * Resolve one addressed chatroom id to the main chatroom that acts as its
 * parent.
 *
 * The palette read, the dialog read and the create call address the open
 * chatroom id. An owned main chatroom resolves to itself. An owned ephemeral
 * chatroom resolves to its stored main parent, so a child created inside a
 * child is a sibling. No missing, foreign, or nested row resolves.
 */

import { ConvexError } from 'convex/values';

import { BACKEND_ERROR_CODES } from '../../../../config/errorCodes';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { isMainChatroom, normalizeChatroomType } from '../../entities/chatroom';

type DbCtx = QueryCtx | MutationCtx;

/** The room fields the stored main-parent rule reads. */
type MainParentRoom = Pick<Doc<'chatroom_rooms'>, '_id' | 'type' | 'parentChatroomId'>;

/**
 * Where one room row leads before any ownership or parent-row check. A main
 * room is its own main parent, an ephemeral room leads to its stored parent,
 * and an ephemeral room with no stored parent leads nowhere.
 */
export type MainParentTarget =
  | { status: 'self' }
  | { status: 'parent'; chatroomId: Id<'chatroom_rooms'> }
  | { status: 'unresolved' };

/**
 * Resolve one room row to the chatroom that acts as its main parent.
 *
 * A main room resolves to itself. An ephemeral room resolves to its stored
 * parent id. An ephemeral room with no stored parent does not resolve.
 */
export function resolveMainParentTarget(room: MainParentRoom): MainParentTarget {
  if (normalizeChatroomType(room.type) === 'main') return { status: 'self' };
  if (room.parentChatroomId === undefined) return { status: 'unresolved' };
  return { status: 'parent', chatroomId: room.parentChatroomId };
}

/**
 * Resolve the room id a chatroom-scoped row must use: the room itself for a
 * main room, or the stored main parent id for an ephemeral room. An ephemeral
 * room with no stored parent fails with INVALID_STATE.
 */
export function requireMainParentChatroomId(room: MainParentRoom): Id<'chatroom_rooms'> {
  const target = resolveMainParentTarget(room);
  if (target.status === 'unresolved') {
    throw new ConvexError({
      code: BACKEND_ERROR_CODES.INVALID_STATE,
      message: 'The ephemeral chatroom has no parent chatroom',
    });
  }
  return target.status === 'self' ? room._id : target.chatroomId;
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
  if (target.status === 'self') return { status: 'resolved', parent: addressed.room };
  return await loadMainParent(ctx, input.userId, target.chatroomId);
}
