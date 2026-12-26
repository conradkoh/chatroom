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
import { resolveMainParentTarget } from '../chatroom/resolve-main-parent-chatroom';

type DbCtx = QueryCtx | MutationCtx;

/** The room a chatroom-scoped saved command must use: the parent for an ephemeral child. */
function resolveSavedCommandChatroomId(room: Doc<'chatroom_rooms'>): Id<'chatroom_rooms'> {
  const target = resolveMainParentTarget(room);
  if (target.status === 'unresolved') {
    throw new ConvexError({
      code: BACKEND_ERROR_CODES.INVALID_STATE,
      message: 'The ephemeral chatroom has no parent chatroom',
    });
  }
  return target.chatroomId;
}

/**
 * Outcome of resolving an addressed room to the room a saved command targets.
 * `missing-parent` means the child exists, but its stored parent is not a main
 * chatroom.
 */
type SavedCommandChatroomResolution =
  | { status: 'resolved'; chatroomId: Id<'chatroom_rooms'>; userId: Id<'users'> }
  | { status: 'missing-parent'; userId: Id<'users'> };

async function resolveSavedCommandChatroomTarget(
  ctx: DbCtx,
  sessionId: string,
  chatroomId: Id<'chatroom_rooms'>
): Promise<SavedCommandChatroomResolution> {
  const access = await requireChatroomAccess(ctx, sessionId, chatroomId);
  const resolved = resolveSavedCommandChatroomId(access.chatroom);
  if (resolved === chatroomId) {
    return { status: 'resolved', chatroomId, userId: access.session.userId };
  }
  const parent = await ctx.db.get('chatroom_rooms', resolved);
  if (parent === null || !isMainChatroom(parent)) {
    return { status: 'missing-parent', userId: access.session.userId };
  }
  const parentAccess = await requireChatroomAccess(ctx, sessionId, resolved);
  return {
    status: 'resolved',
    chatroomId: resolved,
    userId: parentAccess.session.userId,
  };
}

/** Authenticate the addressed room and the main chatroom a saved-command write targets. */
export async function requireSavedCommandChatroom(
  ctx: DbCtx,
  sessionId: string,
  chatroomId: Id<'chatroom_rooms'>
): Promise<{ chatroomId: Id<'chatroom_rooms'>; userId: Id<'users'> }> {
  const target = await resolveSavedCommandChatroomTarget(ctx, sessionId, chatroomId);
  if (target.status === 'missing-parent') {
    throw new ConvexError({
      code: BACKEND_ERROR_CODES.INVALID_STATE,
      message: 'The ephemeral chatroom parent does not exist',
    });
  }
  return { chatroomId: target.chatroomId, userId: target.userId };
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
  const target = await resolveSavedCommandChatroomTarget(ctx, sessionId, chatroomId);
  return {
    chatroomId: target.status === 'resolved' ? target.chatroomId : null,
    userId: target.userId,
  };
}
