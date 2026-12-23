/**
 * Machine command inbox: watch is a bandwidth-light nudge; claim delivers once,
 * then renew/ack manage the lease. A batch claim selects up to `limit` pending
 * rows in one transaction, in the same order as repeated single claims.
 */
// fallow-ignore-file code-duplication
import { ConvexError, v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import {
  MACHINE_COMMAND_CLAIM_BATCH_MAX,
  MACHINE_COMMAND_CLAIM_LEASE_MS,
} from '../../config/reliability';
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

/** Marked pending rows of the machine, by `createdAt` ascending. */
async function findMarkedPending(
  ctx: InboxCtx,
  machineId: string
): Promise<Doc<'chatroom_machineCommandInbox'>[]> {
  // The index orders by `teamSwitchChatroomId` after machine+status; unmarked
  // rows sort first, so scan the pending group for marked rows. A numbered row
  // belongs to the action stream and is never claimable.
  const rows = await ctx.db
    .query('chatroom_machineCommandInbox')
    .withIndex('by_machine_status_team_switch', (q) =>
      q.eq('machineId', machineId).eq('status', 'pending')
    )
    .take(513);
  return rows
    .filter((row) => row.teamSwitchChatroomId !== undefined && row.seq === undefined)
    .sort((a, b) => a.createdAt - b.createdAt);
}

/**
 * Selects up to `limit` claimable rows in claim order: authorized marked
 * team-switch stops by `createdAt`, then ordinary pending rows in
 * `by_machine_status_deadline` order (`deadline` ascending, then the appended
 * `_creationTime`). This is the order repeated `claimNext` calls return on the
 * same snapshot. Each index is read at most once. A row with a stream position
 * belongs to the action stream and is never claimable.
 */
async function selectPendingRows(
  ctx: InboxCtx,
  machineId: string,
  auth: SessionAuth,
  limit: number,
  now: number
): Promise<Doc<'chatroom_machineCommandInbox'>[]> {
  const selected: Doc<'chatroom_machineCommandInbox'>[] = [];
  for (const row of await findMarkedPending(ctx, machineId)) {
    if (selected.length >= limit) break;
    if (await isMarkedRowAuthorized(ctx, row, auth)) selected.push(row);
  }
  if (selected.length >= limit) return selected;
  // Ordinary work only. An unauthorized marked row is invisible, so it must not
  // reappear through the ordinary deadline lookup.
  const rows = await ctx.db
    .query('chatroom_machineCommandInbox')
    .withIndex('by_machine_status_deadline', (q) =>
      q.eq('machineId', machineId).eq('status', 'pending').gt('deadline', now)
    )
    .take(513);
  for (const row of rows) {
    if (selected.length >= limit) break;
    if (row.teamSwitchChatroomId !== undefined) continue;
    if (row.seq !== undefined) continue;
    selected.push(row);
  }
  return selected;
}

/** The wire payload every claim mutation returns for one row. */
function flattenClaimedCommand(row: Doc<'chatroom_machineCommandInbox'>) {
  return {
    commandId: row._id,
    machineId: row.machineId,
    deadline: row.deadline,
    timestamp: row.createdAt,
    ...(row.teamSwitchChatroomId === undefined
      ? {}
      : { teamSwitchChatroomId: row.teamSwitchChatroomId }),
    ...row.command,
  };
}

/** One claimed command as the client receives it. */
type ClaimedCommandPayload = ReturnType<typeof flattenClaimedCommand>;

/**
 * Patches each row to `processing` with one lease and returns its wire payload.
 * The payload reads no leased field, so the rows already in hand are enough.
 */
async function claimSelectedRows(
  ctx: MutationCtx,
  rows: Doc<'chatroom_machineCommandInbox'>[],
  sessionId: string,
  now: number
): Promise<ClaimedCommandPayload[]> {
  const claimed: ClaimedCommandPayload[] = [];
  for (const row of rows) {
    await ctx.db.patch('chatroom_machineCommandInbox', row._id, {
      status: 'processing',
      claimedBySessionId: sessionId,
      leaseExpiresAt: Math.min(now + MACHINE_COMMAND_CLAIM_LEASE_MS, row.deadline),
      attemptCount: row.attemptCount + 1,
    });
    claimed.push(flattenClaimedCommand(row));
  }
  return claimed;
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
    const [row] = await selectPendingRows(ctx, args.machineId, auth, 1, Date.now());
    return { commandId: row?._id ?? null };
  },
});

export const claimNext = mutation({
  args: { ...SessionIdArg, machineId: v.string() },
  handler: async (ctx, args) => {
    const auth = await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const now = Date.now();
    const rows = await selectPendingRows(ctx, args.machineId, auth, 1, now);
    const [claimed] = await claimSelectedRows(ctx, rows, args.sessionId, now);
    return claimed ?? null;
  },
});

/**
 * Clamps a requested batch limit to `1..MACHINE_COMMAND_CLAIM_BATCH_MAX`. Convex
 * `v.number()` admits NaN, which has no order, so NaN claims one row.
 */
function clampClaimLimit(limit: number): number {
  if (Number.isNaN(limit)) return 1;
  return Math.min(MACHINE_COMMAND_CLAIM_BATCH_MAX, Math.max(1, Math.trunc(limit)));
}

export const claimNextBatch = mutation({
  args: { ...SessionIdArg, machineId: v.string(), limit: v.number() },
  handler: async (ctx, args) => {
    const auth = await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const limit = clampClaimLimit(args.limit);
    const now = Date.now();
    const rows = await selectPendingRows(ctx, args.machineId, auth, limit, now);
    return await claimSelectedRows(ctx, rows, args.sessionId, now);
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
    if (row.seq !== undefined) {
      return {
        deleted: false,
        reason: 'action_stream_row',
        message: 'This command is on the machine action stream; the daemon cursor clears it.',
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
      // A numbered row is delivered by the action stream and is cleared by the
      // daemon cursor; deleting it would leave a permanent stream gap.
      if (row.seq !== undefined) continue;
      await ctx.db.delete('chatroom_machineCommandInbox', row._id);
      deleted++;
    }
    return { deleted, retainedStops, deletedCount: deleted };
  },
});
