/** Machine command inbox: watch is a bandwidth-light nudge; claim delivers once, then renew/ack manage the lease. */
// fallow-ignore-file code-duplication
import { ConvexError, v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { MACHINE_COMMAND_CLAIM_LEASE_MS } from '../../config/reliability';
import { authorizeRoomOwnerMachine } from '../../src/domain/usecase/agent/room-owner-machine';
import type { Doc } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { mutation, query } from '../_generated/server';
import { requireMachineOwner } from '../auth/cli/machineAccess';
import { requireSession, type SessionAuth } from '../auth/session';

type InboxCtx = QueryCtx | MutationCtx;

const NOT_FOUND = { code: 'NOT_FOUND', message: 'Command not found' } as const;

/**
 * A marked stop is only visible to the authenticated owner of BOTH its machine
 * and its room. After a re-registration to a different owner the stale marker is
 * invisible and never delivered.
 */
async function isMarkedRowAuthorized(
  ctx: InboxCtx,
  row: Doc<'chatroom_machineCommandInbox'>,
  auth: SessionAuth
): Promise<boolean> {
  if (row.teamSwitchChatroomId === undefined) return true;
  return (
    (await authorizeRoomOwnerMachine(ctx, {
      actorUserId: auth.userId,
      machineId: row.machineId,
      chatroomId: row.teamSwitchChatroomId,
    })) !== null
  );
}

/** A marked team-switch stop always wins over ordinary pending work. */
async function findNextMarkedPending(ctx: InboxCtx, machineId: string, auth: SessionAuth) {
  // The index orders by `teamSwitchChatroomId` after machine+status; unmarked
  // rows sort first, so scan the pending group for the first authorized marked row.
  const rows = await ctx.db
    .query('chatroom_machineCommandInbox')
    .withIndex('by_machine_status_team_switch', (q) =>
      q.eq('machineId', machineId).eq('status', 'pending')
    )
    .take(513);
  const candidates = rows.filter((row) => row.teamSwitchChatroomId !== undefined);
  for (const row of candidates.sort((a, b) => a.createdAt - b.createdAt)) {
    if (await isMarkedRowAuthorized(ctx, row, auth)) return row;
  }
  return undefined;
}

async function findNextPendingInboxRow(ctx: InboxCtx, machineId: string, auth: SessionAuth) {
  const marked = await findNextMarkedPending(ctx, machineId, auth);
  if (marked) return marked;
  // Ordinary work only. An unauthorized marked row is invisible, so it must not
  // reappear through the ordinary deadline lookup.
  const rows = await ctx.db
    .query('chatroom_machineCommandInbox')
    .withIndex('by_machine_status_deadline', (q) =>
      q.eq('machineId', machineId).eq('status', 'pending').gt('deadline', Date.now())
    )
    .take(513);
  return rows.find((row) => row.teamSwitchChatroomId === undefined);
}

async function listMachineInboxRows(ctx: InboxCtx, machineId: string, auth: SessionAuth) {
  const [pending, processing] = await Promise.all([
    ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_machine_status_deadline', (q) =>
        q.eq('machineId', machineId).eq('status', 'pending')
      )
      .collect(),
    ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_machine_status_deadline', (q) =>
        q.eq('machineId', machineId).eq('status', 'processing')
      )
      .collect(),
  ]);

  const rows = [...pending, ...processing].sort((a, b) => a.createdAt - b.createdAt);
  const visible: Doc<'chatroom_machineCommandInbox'>[] = [];
  for (const row of rows) {
    if (await isMarkedRowAuthorized(ctx, row, auth)) visible.push(row);
  }
  return visible;
}

/**
 * Resolve one command row only for an authenticated owner. The session is
 * checked first; an absent id and a foreign machine both return `null`, so a
 * nonowner cannot probe for existence.
 */
async function authorizeCommandRow(
  ctx: MutationCtx,
  sessionId: string,
  commandId: Doc<'chatroom_machineCommandInbox'>['_id']
): Promise<{ row: Doc<'chatroom_machineCommandInbox'>; auth: SessionAuth } | null> {
  const auth = await requireSession(ctx, sessionId);
  const row = await ctx.db.get('chatroom_machineCommandInbox', commandId);
  if (!row) return null;
  try {
    await requireMachineOwner(ctx, sessionId, row.machineId);
  } catch {
    return null;
  }
  if (!(await isMarkedRowAuthorized(ctx, row, auth))) return null;
  return { row, auth };
}

/** Lists all unacknowledged commands currently queued for a machine. */
export const list = query({
  args: { ...SessionIdArg, machineId: v.string() },
  handler: async (ctx, args) => {
    const auth = await requireMachineOwner(ctx, args.sessionId, args.machineId);
    return await listMachineInboxRows(ctx, args.machineId, auth);
  },
});

export const watchNext = query({
  args: { ...SessionIdArg, machineId: v.string() },
  handler: async (ctx, args) => {
    const auth = await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const row = await findNextPendingInboxRow(ctx, args.machineId, auth);
    return { commandId: row?._id ?? null };
  },
});

export const claimNext = mutation({
  args: { ...SessionIdArg, machineId: v.string() },
  // fallow-ignore-next-line complexity
  handler: async (ctx, args) => {
    const auth = await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const row = await findNextPendingInboxRow(ctx, args.machineId, auth);
    if (!row) return null;
    await ctx.db.patch('chatroom_machineCommandInbox', row._id, {
      status: 'processing',
      claimedBySessionId: args.sessionId,
      leaseExpiresAt: Math.min(Date.now() + MACHINE_COMMAND_CLAIM_LEASE_MS, row.deadline),
      attemptCount: row.attemptCount + 1,
    });
    const claimed = await ctx.db.get('chatroom_machineCommandInbox', row._id);
    if (!claimed || claimed.status !== 'processing') return null;
    return {
      commandId: claimed._id,
      machineId: claimed.machineId,
      deadline: claimed.deadline,
      timestamp: claimed.createdAt,
      ...(claimed.teamSwitchChatroomId === undefined
        ? {}
        : { teamSwitchChatroomId: claimed.teamSwitchChatroomId }),
      ...claimed.command,
    };
  },
});

export const renewClaim = mutation({
  args: { ...SessionIdArg, commandId: v.id('chatroom_machineCommandInbox') },
  handler: async (ctx, args) => {
    // Authenticate first: an absent id and a foreign machine are indistinguishable.
    const authorized = await authorizeCommandRow(ctx, args.sessionId, args.commandId);
    if (!authorized) throw new ConvexError(NOT_FOUND);
    const { row } = authorized;
    if (row.status !== 'processing' || row.claimedBySessionId !== args.sessionId)
      throw new ConvexError({ code: 'NOT_AUTHORIZED', message: 'Not owner of command claim' });
    const leaseExpiresAt = Math.min(Date.now() + MACHINE_COMMAND_CLAIM_LEASE_MS, row.deadline);
    await ctx.db.patch('chatroom_machineCommandInbox', args.commandId, { leaseExpiresAt });
    return { leaseExpiresAt };
  },
});

export const acknowledge = mutation({
  args: { ...SessionIdArg, commandId: v.id('chatroom_machineCommandInbox') },
  // fallow-ignore-next-line complexity
  handler: async (ctx, args) => {
    // Authenticate first: absent and foreign ids share one result.
    const authorized = await authorizeCommandRow(ctx, args.sessionId, args.commandId);
    if (!authorized) return { deleted: false };
    const { row } = authorized;
    if (row.status !== 'processing' || row.claimedBySessionId !== args.sessionId)
      throw new ConvexError({ code: 'NOT_AUTHORIZED', message: 'Not owner of command claim' });
    // A marked team-switch stop is deleted only by the authenticated shutdown
    // fact. The generic acknowledgement must never simulate physical completion.
    if (row.teamSwitchChatroomId !== undefined) return { deleted: false };
    await ctx.db.delete('chatroom_machineCommandInbox', args.commandId);
    return { deleted: true };
  },
});

/** Deletes one queued command. Used by the machine queue maintenance UI. */
export const deleteCommand = mutation({
  args: { ...SessionIdArg, commandId: v.id('chatroom_machineCommandInbox') },
  handler: async (ctx, args) => {
    const authorized = await authorizeCommandRow(ctx, args.sessionId, args.commandId);
    if (!authorized) return { deleted: false };
    const { row } = authorized;
    if (row.teamSwitchChatroomId !== undefined) {
      return {
        deleted: false,
        reason: 'team_switch_in_progress',
        message:
          'This stop is a team-switch barrier; it is cleared only by the daemon confirmation.',
      };
    }
    await ctx.db.delete('chatroom_machineCommandInbox', args.commandId);
    return { deleted: true };
  },
});

/** Deletes every pending or processing command currently queued for a machine. */
export const deleteAll = mutation({
  args: { ...SessionIdArg, machineId: v.string() },
  handler: async (ctx, args) => {
    const auth = await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const rows = await listMachineInboxRows(ctx, args.machineId, auth);
    let deleted = 0;
    let retainedStops = 0;
    for (const row of rows) {
      if (row.teamSwitchChatroomId !== undefined) {
        retainedStops++;
        continue;
      }
      await ctx.db.delete('chatroom_machineCommandInbox', row._id);
      deleted++;
    }
    return { deleted, retainedStops, deletedCount: deleted };
  },
});
