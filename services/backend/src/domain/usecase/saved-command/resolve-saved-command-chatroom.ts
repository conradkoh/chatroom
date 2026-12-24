/**
 * Saved command chatroom resolution.
 *
 * An ephemeral chatroom owns no saved commands. Every saved-command read and
 * write resolves the addressed room to its main parent before it touches a row,
 * so no `chatroom_savedCommands` row stores an ephemeral chatroom id.
 *
 * Access is checked on the addressed room first (the caller may address the
 * child) and again on the parent, so a user who can open the child can act on
 * the parent's commands.
 */

import { ConvexError } from 'convex/values';

import { BACKEND_ERROR_CODES } from '../../../../config/errorCodes';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { requireChatroomAccess } from '../../../../convex/auth/chatroomAccess';
import { isMainChatroom } from '../../entities/chatroom';

type DbCtx = QueryCtx | MutationCtx;

/** The room a chatroom-scoped saved command must use: the parent for an ephemeral child. */
function resolveSavedCommandChatroomId(room: Doc<'chatroom_rooms'>): Id<'chatroom_rooms'> {
  if (isMainChatroom(room)) return room._id;
  if (room.parentChatroomId === undefined) {
    throw new ConvexError({
      code: BACKEND_ERROR_CODES.INVALID_STATE,
      message: 'The ephemeral chatroom has no parent chatroom',
    });
  }
  return room.parentChatroomId;
}

// fallow-ignore-next-line complexity
async function resolveAuthorizedSavedCommandChatroom(
  ctx: DbCtx,
  sessionId: string,
  chatroomId: Id<'chatroom_rooms'>,
  allowMissingParent: boolean
): Promise<{ chatroomId: Id<'chatroom_rooms'> | null; userId: Id<'users'> }> {
  const access = await requireChatroomAccess(ctx, sessionId, chatroomId);
  const resolved = resolveSavedCommandChatroomId(access.chatroom);
  if (resolved === chatroomId) {
    return { chatroomId, userId: access.session.userId };
  }
  const parent = await ctx.db.get('chatroom_rooms', resolved);
  if (parent === null || !isMainChatroom(parent)) {
    if (allowMissingParent) return { chatroomId: null, userId: access.session.userId };
    throw new ConvexError({
      code: BACKEND_ERROR_CODES.INVALID_STATE,
      message: 'The ephemeral chatroom parent does not exist',
    });
  }
  const parentAccess = await requireChatroomAccess(ctx, sessionId, resolved);
  return { chatroomId: resolved, userId: parentAccess.session.userId };
}

/** Authenticate the addressed room and the main chatroom a saved-command write targets. */
export async function requireSavedCommandChatroom(
  ctx: DbCtx,
  sessionId: string,
  chatroomId: Id<'chatroom_rooms'>
): Promise<{ chatroomId: Id<'chatroom_rooms'>; userId: Id<'users'> }> {
  const access = await resolveAuthorizedSavedCommandChatroom(ctx, sessionId, chatroomId, false);
  if (access.chatroomId === null) {
    throw new Error('Required saved command chatroom was not resolved');
  }
  return { chatroomId: access.chatroomId, userId: access.userId };
}

/**
 * Resolve the chatroom a saved-command read targets.
 *
 * A child with a missing parent has no chatroom-scoped commands to read, so the
 * caller keeps reading the user-scoped commands and passes no chatroom id.
 */
export async function requireAvailableSavedCommandChatroom(
  ctx: DbCtx,
  sessionId: string,
  chatroomId: Id<'chatroom_rooms'>
): Promise<{ chatroomId: Id<'chatroom_rooms'> | null; userId: Id<'users'> }> {
  return await resolveAuthorizedSavedCommandChatroom(ctx, sessionId, chatroomId, true);
}
