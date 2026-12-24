import { v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import type { Id } from './_generated/dataModel';
import { internalMutation, mutation, query } from './_generated/server';
import { upsertSessionLastActivityAt } from './lib/lastAtProjections';

/**
 * Device info for session tracking.
 */
export interface DeviceInfo {
  userAgent?: string | undefined;
  browser?: string | undefined;
  os?: string | undefined;
  device?: string | undefined;
}

/**
 * Session information returned to the frontend.
 */
export interface SessionInfo {
  _id: Id<'sessions'>;
  createdAt: number;
  lastActivityAt?: number | undefined;
  authMethod?: string | undefined;
  deviceInfo?: DeviceInfo | undefined;
  isCurrent: boolean;
}

/**
 * Lists all sessions for the current authenticated user.
 */
export const listMySessions = query({
  args: {
    ...SessionIdArg,
  },
  handler: async (
    ctx,
    args
  ): Promise<{
    success: boolean;
    sessions?: SessionInfo[] | undefined;
    reason?: string | undefined;
  }> => {
    // Get the current session and user
    const currentSession = await ctx.db
      .query('sessions')
      .withIndex('by_sessionId', (q) => q.eq('sessionId', args.sessionId))
      .first();

    if (!currentSession || !currentSession.userId) {
      return { success: false, reason: 'not_authenticated' };
    }

    // Get all sessions for this user
    const allSessions = await ctx.db
      .query('sessions')
      .withIndex('by_userId', (q) => q.eq('userId', currentSession.userId))
      .collect();

    // Map to session info, marking the current session.
    // Activity recency comes from the dedicated projection; sessions without
    // an activity event have no row and keep the field undefined.
    const sessions: SessionInfo[] = [];
    for (const session of allSessions) {
      const projection = await ctx.db
        .query('chatroom_sessionLastActivityAt')
        .withIndex('by_sessionId', (q) => q.eq('sessionId', session._id))
        .first();
      sessions.push({
        _id: session._id,
        createdAt: session.createdAt,
        lastActivityAt: projection?.lastActivityAt,
        authMethod: session.authMethod,
        deviceInfo: session.deviceInfo,
        isCurrent: session.sessionId === args.sessionId,
      });
    }

    // Sort by last activity (most recent first), with current session at top
    sessions.sort((a, b) => {
      if (a.isCurrent) return -1;
      if (b.isCurrent) return 1;
      const aTime = a.lastActivityAt ?? a.createdAt;
      const bTime = b.lastActivityAt ?? b.createdAt;
      return bTime - aTime;
    });

    return { success: true, sessions };
  },
});

/**
 * Updates the device info and last activity timestamp for a session.
 * Called when the frontend detects activity or has device info to report.
 */
export const updateSessionActivity = mutation({
  args: {
    deviceInfo: v.optional(
      v.object({
        userAgent: v.optional(v.string()),
        browser: v.optional(v.string()),
        os: v.optional(v.string()),
        device: v.optional(v.string()),
      })
    ),
    ...SessionIdArg,
  },
  handler: async (ctx, args): Promise<{ success: boolean }> => {
    // Get the current session
    const currentSession = await ctx.db
      .query('sessions')
      .withIndex('by_sessionId', (q) => q.eq('sessionId', args.sessionId))
      .first();

    if (!currentSession) {
      return { success: false };
    }

    const now = Date.now();

    // Only update device info if provided and not already set.
    // Activity recency is recorded in the dedicated projection below.
    if (args.deviceInfo && !currentSession.deviceInfo) {
      await ctx.db.patch('sessions', currentSession._id, {
        deviceInfo: args.deviceInfo,
      });
    }
    await upsertSessionLastActivityAt(ctx, currentSession._id, now);

    return { success: true };
  },
});

/**
 * Internal mutation to update session with device info during login.
 */
export const updateSessionDeviceInfo = internalMutation({
  args: {
    sessionId: v.id('sessions'),
    deviceInfo: v.object({
      userAgent: v.optional(v.string()),
      browser: v.optional(v.string()),
      os: v.optional(v.string()),
      device: v.optional(v.string()),
    }),
    lastActivityAt: v.number(),
  },
  handler: async (ctx, args): Promise<void> => {
    await ctx.db.patch('sessions', args.sessionId, {
      deviceInfo: args.deviceInfo,
    });
    await upsertSessionLastActivityAt(ctx, args.sessionId, args.lastActivityAt);
  },
});
