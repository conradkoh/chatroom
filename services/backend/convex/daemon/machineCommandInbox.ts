/** Machine command inbox: watch is a bandwidth-light nudge; claim delivers once, then renew/ack manage the lease. */
// fallow-ignore-file code-duplication
import { ConvexError, v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { MACHINE_COMMAND_CLAIM_LEASE_MS } from '../../config/reliability';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { mutation, query } from '../_generated/server';
import { requireMachineOwner } from '../auth/cli/machineAccess';

type InboxCtx = QueryCtx | MutationCtx;

/** A marked team-switch stop always wins over ordinary pending work. */
async function findNextMarkedPending(ctx: InboxCtx, machineId: string) {
  // The index orders by `teamSwitchChatroomId` after machine+status; unmarked
  // rows sort first, so scan the pending group for the first marked row.
  const rows = await ctx.db
    .query('chatroom_machineCommandInbox')
    .withIndex('by_machine_status_team_switch', (q) =>
      q.eq('machineId', machineId).eq('status', 'pending')
    )
    .take(513);
  return rows
    .filter((row) => row.teamSwitchChatroomId !== undefined)
    .sort((a, b) => a.createdAt - b.createdAt)[0];
}

async function findNextPendingInboxRow(ctx: InboxCtx, machineId: string) {
  const marked = await findNextMarkedPending(ctx, machineId);
  if (marked) return marked;
  return await ctx.db
    .query('chatroom_machineCommandInbox')
    .withIndex('by_machine_status_deadline', (q) =>
      q.eq('machineId', machineId).eq('status', 'pending').gt('deadline', Date.now())
    )
    .first();
}

async function listMachineInboxRows(ctx: InboxCtx, machineId: string) {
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

  return [...pending, ...processing].sort((a, b) => a.createdAt - b.createdAt);
}

/** Lists all unacknowledged commands currently queued for a machine. */
export const list = query({
  args: { ...SessionIdArg, machineId: v.string() },
  handler: async (ctx, args) => {
    await requireMachineOwner(ctx, args.sessionId, args.machineId);
    return await listMachineInboxRows(ctx, args.machineId);
  },
});

export const watchNext = query({
  args: { ...SessionIdArg, machineId: v.string() },
  handler: async (ctx, args) => {
    await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const row = await findNextPendingInboxRow(ctx, args.machineId);
    return { commandId: row?._id ?? null };
  },
});

export const claimNext = mutation({
  args: { ...SessionIdArg, machineId: v.string() },
  // fallow-ignore-next-line complexity
  handler: async (ctx, args) => {
    await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const row = await findNextPendingInboxRow(ctx, args.machineId);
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
    const row = await ctx.db.get('chatroom_machineCommandInbox', args.commandId);
    if (!row) throw new ConvexError({ code: 'NOT_FOUND', message: 'Command not found' });
    await requireMachineOwner(ctx, args.sessionId, row.machineId);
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
    const row = await ctx.db.get('chatroom_machineCommandInbox', args.commandId);
    if (!row) return { deleted: false };
    await requireMachineOwner(ctx, args.sessionId, row.machineId);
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
    const row = await ctx.db.get('chatroom_machineCommandInbox', args.commandId);
    if (!row) return { deleted: false };
    await requireMachineOwner(ctx, args.sessionId, row.machineId);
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
    await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const rows = await listMachineInboxRows(ctx, args.machineId);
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
