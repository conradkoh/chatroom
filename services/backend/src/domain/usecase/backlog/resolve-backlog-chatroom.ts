/**
 * Backlog chatroom resolution.
 *
 * An ephemeral chatroom has no backlog of its own. Every backlog read and write
 * resolves the addressed room to its parent before it touches a row, so the
 * single-row invariant holds by construction: no `chatroom_backlog` row ever
 * stores an ephemeral chatroom id.
 *
 * Access is checked on the addressed room first (the caller may address the
 * child) and again on the parent, so a user who can open the child can act on
 * the parent's items.
 */

import { ConvexError } from 'convex/values';

import { BACKEND_ERROR_CODES } from '../../../../config/errorCodes';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { requireChatroomAccess } from '../../../../convex/auth/chatroomAccess';
import { normalizeChatroomType } from '../../entities/chatroom';

type DbCtx = QueryCtx | MutationCtx;

/** The room a backlog row must use: the parent for an ephemeral child. */
// fallow-ignore-next-line unused-export
export function resolveBacklogChatroomId(room: Doc<'chatroom_rooms'>): Id<'chatroom_rooms'> {
  if (normalizeChatroomType(room.type) !== 'ephemeral') return room._id;
  if (room.parentChatroomId === undefined) {
    throw new ConvexError({
      code: BACKEND_ERROR_CODES.INVALID_STATE,
      message: 'The ephemeral chatroom has no parent chatroom',
    });
  }
  return room.parentChatroomId;
}

async function resolveAuthorizedBacklogChatroom(
  ctx: DbCtx,
  sessionId: string,
  chatroomId: Id<'chatroom_rooms'>,
  allowDeletedParent: boolean
): Promise<{ chatroomId: Id<'chatroom_rooms'> | null; userId: Id<'users'> }> {
  const access = await requireChatroomAccess(ctx, sessionId, chatroomId);
  const resolved = resolveBacklogChatroomId(access.chatroom);
  if (resolved === chatroomId) {
    return { chatroomId, userId: access.session.userId };
  }
  if (allowDeletedParent && !(await ctx.db.get('chatroom_rooms', resolved))) {
    return { chatroomId: null, userId: access.session.userId };
  }
  const parentAccess = await requireChatroomAccess(ctx, sessionId, resolved);
  return { chatroomId: resolved, userId: parentAccess.session.userId };
}

/** Authenticate the addressed room and its backlog owner. */
export async function requireBacklogChatroom(
  ctx: DbCtx,
  sessionId: string,
  chatroomId: Id<'chatroom_rooms'>
): Promise<{ chatroomId: Id<'chatroom_rooms'>; userId: Id<'users'> }> {
  const access = await resolveAuthorizedBacklogChatroom(ctx, sessionId, chatroomId, false);
  if (access.chatroomId === null) throw new Error('Required backlog chatroom was not resolved');
  return { chatroomId: access.chatroomId, userId: access.userId };
}

/**
 * Resolve an optional backlog owner for an attachment read.
 *
 * A deleted parent has no backlog rows to expose, so callers can keep reading
 * child-owned content and omit those attachments. Existing parents still need
 * authorization before any backlog row is read.
 */
export async function requireAvailableBacklogChatroom(
  ctx: DbCtx,
  sessionId: string,
  chatroomId: Id<'chatroom_rooms'>
): Promise<{ chatroomId: Id<'chatroom_rooms'> | null; userId: Id<'users'> }> {
  return resolveAuthorizedBacklogChatroom(ctx, sessionId, chatroomId, true);
}
