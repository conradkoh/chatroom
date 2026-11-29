/**
 * Chatroom-scoped authentication and authorization helpers.
 *
 * Use these when an endpoint requires the caller to have access to a specific chatroom.
 *
 * ## Naming convention
 * - `requireChatroomAccess` — fail-closed: throws ConvexError if session or chatroom access fails.
 * - `getChatroomAccess`     — fail-open: returns null if auth fails.
 *
 * ## Breakout sessions
 * A breakout agent authenticates with a room-scoped token from `chatroom_breakoutSessions`.
 * It is honoured here and nowhere else: see the invariant in `sessionValidation.ts`.
 */

import { ConvexError } from 'convex/values';

import { validateSession, type ValidatedSession } from './sessionValidation';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';

/**
 * How much room scope a call site grants.
 *
 * - `user`   — user/browser surfaces; a breakout session is rejected outright.
 * - `shared` — a function a `chatroom breakout` command calls. A breakout session is accepted for
 *              its own room only. Ordinary CLI/web sessions behave exactly as before.
 * - `agent`  — an agent-authored write. A breakout room requires the room-scoped breakout session
 *              (`BREAKOUT_COMMANDS_REQUIRED` otherwise); main rooms are unchanged.
 */
export type ChatroomAccessPolicy = 'user' | 'shared' | 'agent';

/** A validated session, plus the single room a breakout session may act in. */
export interface AuthenticatedSession extends ValidatedSession {
  breakoutChatroomId?: Id<'chatroom_rooms'>;
}

/** Authenticated chatroom access result containing session and chatroom document. */
export interface AuthenticatedChatroomAccess {
  session: AuthenticatedSession;
  chatroom: Doc<'chatroom_rooms'>;
}

/** Checks if a user has access to a chatroom and returns the chatroom document. */
async function checkChatroomAccess(
  ctx: QueryCtx | MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  userId: Id<'users'>
): Promise<{ ok: true; chatroom: Doc<'chatroom_rooms'> } | { ok: false; reason: string }> {
  const chatroom = await ctx.db.get('chatroom_rooms', chatroomId);

  if (!chatroom) {
    return { ok: false, reason: 'Chatroom not found' };
  }

  if (chatroom.ownerId !== userId) {
    return { ok: false, reason: 'Access denied: You do not own this chatroom' };
  }

  return { ok: true, chatroom };
}

/** The un-revoked breakout session row for `sessionId`, or null. Sessions are never reused. */
async function findActiveBreakoutSession(
  ctx: QueryCtx | MutationCtx,
  sessionId: string
): Promise<Doc<'chatroom_breakoutSessions'> | null> {
  const row = await ctx.db
    .query('chatroom_breakoutSessions')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
    .first();
  if (!row || row.revokedAt !== undefined) return null;
  return row;
}

/** True when the room has a lifecycle row that is retired. Seeded/legacy rooms have no row. */
async function isBreakoutRoomRetired(
  ctx: QueryCtx | MutationCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<boolean> {
  const row = await ctx.db
    .query('chatroom_breakoutRooms')
    .withIndex('by_chatroomId', (q) => q.eq('chatroomId', chatroomId))
    .first();
  return row !== null && (row.lifecycle === 'retired' || row.isActive === false);
}

/** Validates session and chatroom access under `policy`, returning session info and chatroom. */
export async function requireChatroomAccess(
  ctx: QueryCtx | MutationCtx,
  sessionId: string,
  chatroomId: Id<'chatroom_rooms'>,
  policy: ChatroomAccessPolicy = 'user'
): Promise<AuthenticatedChatroomAccess> {
  // 1) Ordinary CLI / web session — behaviour is unchanged except for the `'agent'` policy.
  const sessionResult = await validateSession(ctx, sessionId);

  if (sessionResult.ok) {
    const accessResult = await checkChatroomAccess(ctx, chatroomId, sessionResult.userId);
    if (!accessResult.ok) {
      throw new ConvexError({ code: 'ACCESS_DENIED', message: accessResult.reason });
    }

    // Agent-authored writes on a breakout room must come from the room-scoped credential.
    if (policy === 'agent' && accessResult.chatroom.breakoutParentId !== undefined) {
      throw new ConvexError({
        code: 'BREAKOUT_COMMANDS_REQUIRED',
        message:
          'This is a breakout room; use `chatroom breakout <command>` from inside the room container.',
      });
    }

    return {
      session: {
        sessionId: sessionResult.sessionId,
        userId: sessionResult.userId,
        userName: sessionResult.userName,
        sessionType: sessionResult.sessionType,
      },
      chatroom: accessResult.chatroom,
    };
  }

  // 2) Room-scoped breakout session.
  const breakout = await findActiveBreakoutSession(ctx, sessionId);
  if (!breakout) {
    throw new ConvexError({
      code: 'AUTH_FAILED',
      message: `Authentication failed: ${sessionResult.reason}`,
    });
  }

  // Scope first, policy second: a breakout session is never valid outside its own room, and that
  // must read as ACCESS_DENIED rather than as a policy refusal.
  if (breakout.chatroomId !== chatroomId) {
    throw new ConvexError({
      code: 'ACCESS_DENIED',
      message: 'Access denied: a breakout session is scoped to its own breakout room',
    });
  }

  const chatroom = await ctx.db.get('chatroom_rooms', chatroomId);
  if (!chatroom) {
    throw new ConvexError({ code: 'ACCESS_DENIED', message: 'Chatroom not found' });
  }
  if (await isBreakoutRoomRetired(ctx, chatroomId)) {
    throw new ConvexError({
      code: 'ACCESS_DENIED',
      message: 'Access denied: this breakout room is retired',
    });
  }

  if (policy === 'user') {
    throw new ConvexError({
      code: 'BREAKOUT_SESSION_NOT_PERMITTED',
      message: 'Breakout sessions can only act inside their own breakout room',
    });
  }

  return {
    session: {
      sessionId: breakout.sessionId,
      userId: breakout.userId,
      sessionType: 'breakout',
      breakoutChatroomId: breakout.chatroomId,
    },
    chatroom,
  };
}

/**
 * Fail closed for user-only entry points that carry no chatroom id (`chatrooms.create`,
 * `machines.refreshCapabilities`). A breakout session must never reach them.
 */
export async function rejectBreakoutSession(
  ctx: QueryCtx | MutationCtx,
  sessionId: string
): Promise<void> {
  if (await findActiveBreakoutSession(ctx, sessionId)) {
    throw new ConvexError({
      code: 'BREAKOUT_SESSION_NOT_PERMITTED',
      message: 'Breakout sessions can only act inside their own breakout room',
    });
  }
}

/**
 * Host processes (command runner, agentic-query hosts) must never run inside a breakout room,
 * because they would execute on the host in a workspace the room does not own.
 */
export function assertBreakoutFeatureAvailable(chatroom: { breakoutParentId?: unknown }): void {
  if (chatroom.breakoutParentId !== undefined) {
    throw new ConvexError({
      code: 'BREAKOUT_FEATURE_UNAVAILABLE',
      message: 'This feature is not available in breakout rooms.',
    });
  }
}

/**
 * Resolves the room whose backlog a caller is addressing. A breakout room shares its parent's
 * backlog; a main room owns its own. Authorization runs under the `'shared'` policy so a
 * `chatroom breakout` backlog command works while a breakout session is still refused every
 * other room.
 */
export async function requireBacklogScope(
  ctx: QueryCtx | MutationCtx,
  sessionId: string,
  chatroomId: Id<'chatroom_rooms'>
): Promise<{
  backlogChatroomId: Id<'chatroom_rooms'>;
  actingChatroomId: Id<'chatroom_rooms'>;
  chatroom: Doc<'chatroom_rooms'>;
}> {
  const { chatroom } = await requireChatroomAccess(ctx, sessionId, chatroomId, 'shared');
  return {
    backlogChatroomId: chatroom.breakoutParentId ?? chatroom._id,
    actingChatroomId: chatroom._id,
    chatroom,
  };
}

/**
 * Like requireChatroomAccess but returns null instead of throwing when auth fails.
 * Use for optional-auth queries that return empty results for unauthenticated users.
 */
export async function getChatroomAccess(
  ctx: QueryCtx | MutationCtx,
  sessionId: string,
  chatroomId: Id<'chatroom_rooms'>
): Promise<{ userId: Id<'users'>; chatroom: Doc<'chatroom_rooms'> } | null> {
  try {
    const result = await requireChatroomAccess(ctx, sessionId, chatroomId);
    return { userId: result.session.userId, chatroom: result.chatroom };
  } catch {
    return null;
  }
}
