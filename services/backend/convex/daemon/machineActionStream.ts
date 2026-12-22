// fallow-ignore-file code-duplication
import { v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { WorkspaceAgentConfigInboxStatus } from '../../src/domain/entities/chatroom-workspace-agent-config-inbox';
import type { Doc } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { mutation, query } from '../_generated/server';
import { requireMachineOwner } from '../auth/cli/machineAccess';

/**
 * Per-machine action stream: one ordered sequence shared by every kind, and
 * one durable daemon cursor. Convex appends an entry and bumps the machine
 * head in the same mutation, so the daemon can apply entries in strict `seq`
 * order.
 *
 * Every source table keeps its own rows; `listAfterSeq` merges them by the
 * shared `seq`. Configuration is the only source kind in this slice.
 */

/** Upper bound on one page request so one read stays small. */
const MAX_PAGE_SIZE = 200;

type ReadCtx = QueryCtx | MutationCtx;

/** The per-machine head row, or null before the first stream write. */
async function readHeadRow(
  ctx: ReadCtx,
  machineId: string
): Promise<Doc<'chatroom_machineActionSeqHeads'> | null> {
  return await ctx.db
    .query('chatroom_machineActionSeqHeads')
    .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
    .first();
}

/** One configuration entry on the machine action stream. */
function toConfigEntry(row: Doc<'chatroomWorkspaceAgentConfigInbox'>) {
  return { seq: row.seq as number, kind: 'agent_config' as const, event: row };
}

/**
 * Marks numbered pending configuration rows at or below the acknowledged
 * cursor processed. The rows written before `seq` existed hold an undefined
 * position in this index, which an `lte` bound also matches, so they are
 * skipped and stay for the daemon's legacy seed.
 */
async function markAppliedConfigRowsProcessed(
  ctx: MutationCtx,
  machineId: string,
  acknowledgedSeq: number
): Promise<void> {
  if (acknowledgedSeq <= 0) return;
  const pending = WorkspaceAgentConfigInboxStatus.Pending;
  const rows = await ctx.db
    .query('chatroomWorkspaceAgentConfigInbox')
    .withIndex('by_machine_status_seq', (q) =>
      q.eq('machineId', machineId).eq('status', pending).lte('seq', acknowledgedSeq)
    )
    .collect();
  const processedAt = Date.now();
  for (const row of rows) {
    if (!isAppliedNumberedRow(row.seq, acknowledgedSeq)) continue;
    await ctx.db.patch('chatroomWorkspaceAgentConfigInbox', row._id, {
      status: WorkspaceAgentConfigInboxStatus.Processed,
      processedAt,
    });
  }
}

/** True only for numbered rows at or below the acknowledged cursor. */
function isAppliedNumberedRow(seq: number | undefined, acknowledgedSeq: number): boolean {
  return typeof seq === 'number' && seq <= acknowledgedSeq;
}

/**
 * Stream head for one machine: the last allocated position and the last
 * position the daemon confirmed applied.
 */
export const getHead = query({
  args: { ...SessionIdArg, machineId: v.string() },
  handler: async (ctx, args) => {
    await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const head = await readHeadRow(ctx, args.machineId);
    if (head === null) return { seq: 0, acknowledgedSeq: 0 };
    return { seq: head.seq, acknowledgedSeq: head.acknowledgedSeq ?? 0 };
  },
});

/**
 * Entries after the daemon cursor, merged across kinds by the shared `seq` and
 * ordered ascending. Both pending and processed rows are returned: the daemon
 * cursor is the authority for what is applied.
 */
export const listAfterSeq = query({
  args: {
    ...SessionIdArg,
    machineId: v.string(),
    afterSeq: v.number(),
    limit: v.number(),
  },
  handler: async (ctx, args) => {
    await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const limit = Math.min(Math.max(1, Math.floor(args.limit)), MAX_PAGE_SIZE);
    const rows = await ctx.db
      .query('chatroomWorkspaceAgentConfigInbox')
      .withIndex('by_machine_seq', (q) =>
        q.eq('machineId', args.machineId).gt('seq', args.afterSeq)
      )
      .order('asc')
      .take(limit + 1);
    const page = rows.slice(0, limit);
    const entries = page
      .filter((row) => typeof row.seq === 'number')
      .map((row) => toConfigEntry(row));
    return { entries, hasMore: rows.length > limit };
  },
});

/**
 * Advances the acknowledged cursor, monotonically. Marks applied configuration
 * rows processed so the legacy inbox stays consistent for older daemons.
 */
export const acknowledge = mutation({
  args: { ...SessionIdArg, machineId: v.string(), appliedSeq: v.number() },
  handler: async (ctx, args) => {
    await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const head = await readHeadRow(ctx, args.machineId);
    if (head === null) return { acknowledgedSeq: 0 };
    const current = head.acknowledgedSeq ?? 0;
    const acknowledgedSeq = Math.max(current, args.appliedSeq);
    if (acknowledgedSeq !== current) {
      await ctx.db.patch('chatroom_machineActionSeqHeads', head._id, {
        acknowledgedSeq,
        updatedAt: Date.now(),
      });
    }
    await markAppliedConfigRowsProcessed(ctx, args.machineId, acknowledgedSeq);
    return { acknowledgedSeq };
  },
});
