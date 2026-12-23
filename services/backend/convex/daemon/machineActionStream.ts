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
 * shared `seq`. Configuration, numbered command, and task change rows are the
 * source kinds.
 */

/** Upper bound on one page request so one read stays small. */
const MAX_PAGE_SIZE = 200;

/** Upper bound on ordinary command rows pruned by one acknowledgement. */
const MAX_APPLIED_COMMAND_DELETES = 500;

type ReadCtx = QueryCtx | MutationCtx;

/** A configuration row that carries its shared stream position. */
type NumberedConfigRow = Doc<'chatroomWorkspaceAgentConfigInbox'> & { readonly seq: number };

/** A command row that carries its shared stream position. */
type NumberedCommandRow = Doc<'chatroom_machineCommandInbox'> & { readonly seq: number };

/** True only for a configuration row allocated a stream position. */
function isNumberedConfigRow(
  row: Doc<'chatroomWorkspaceAgentConfigInbox'>
): row is NumberedConfigRow {
  return typeof row.seq === 'number';
}

/** True only for a command row allocated a stream position. */
function isNumberedCommandRow(row: Doc<'chatroom_machineCommandInbox'>): row is NumberedCommandRow {
  return typeof row.seq === 'number';
}

/**
 * Clamps a requested page limit to `1..MAX_PAGE_SIZE`. Convex `v.number()`
 * admits NaN, which has no order, so NaN requests one entry.
 */
function clampPageLimit(limit: number): number {
  if (Number.isNaN(limit)) return 1;
  return Math.min(MAX_PAGE_SIZE, Math.max(1, Math.trunc(limit)));
}

/** True for a non-negative integer stream position. */
function isStreamPosition(value: number): boolean {
  return Number.isInteger(value) && value >= 0;
}

/** Monotonic acknowledged position: ignore invalid input and clamp to the head. */
function nextAcknowledgedSeq(current: number, requested: number, headSeq: number): number {
  if (!isStreamPosition(requested)) return current;
  return Math.max(current, Math.min(requested, headSeq));
}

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

/**
 * Opaque stream incarnation identity: the head row `_id`, or null before the
 * first stream write. The row id is unique and immutable, so a recreated head
 * row yields a new identity with no schema field.
 */
function streamIdOf(head: Doc<'chatroom_machineActionSeqHeads'> | null): string | null {
  return head?._id ?? null;
}

/** One configuration entry on the machine action stream. */
function toConfigEntry(row: NumberedConfigRow) {
  return { seq: row.seq, kind: 'agent_config' as const, event: row };
}

/** One start, restart, task-completion, or stop command entry on the machine action stream. */
function toCommandEntry(row: NumberedCommandRow) {
  return {
    seq: row.seq,
    kind: 'agent_command' as const,
    commandId: row._id,
    deadline: row.deadline,
    timestamp: row.createdAt,
    command: row.command,
    ...(row.teamSwitchChatroomId === undefined
      ? {}
      : { teamSwitchChatroomId: row.teamSwitchChatroomId }),
  };
}

/** One task ingress or transitional task change on the machine action stream. */
function toTaskChangeEntry(row: Doc<'chatroom_machineTaskChanges'>) {
  return {
    seq: row.seq,
    kind: 'task_change' as const,
    chatroomId: row.chatroomId,
    taskId: row.taskId,
    role: row.role,
    op: row.op,
    task: row.task,
    origin: row.origin,
  };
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
 * Deletes ordinary numbered command rows the daemon confirmed applied. A
 * marked team-switch stop row stays until its completion fact deletes it, so
 * the barrier cannot be released by a cursor acknowledgement. Unnumbered legacy
 * rows sort before every number in the index, so the scan starts above zero and
 * they cannot consume the delete budget.
 */
async function deleteAppliedOrdinaryCommands(
  ctx: MutationCtx,
  machineId: string,
  acknowledgedSeq: number
): Promise<void> {
  if (acknowledgedSeq <= 0) return;
  const rows = await ctx.db
    .query('chatroom_machineCommandInbox')
    .withIndex('by_machine_seq', (q) =>
      q.eq('machineId', machineId).gt('seq', 0).lte('seq', acknowledgedSeq)
    )
    .take(MAX_APPLIED_COMMAND_DELETES);
  for (const row of rows) {
    if (!isAppliedNumberedRow(row.seq, acknowledgedSeq)) continue;
    if (row.teamSwitchChatroomId !== undefined) continue;
    await ctx.db.delete('chatroom_machineCommandInbox', row._id);
  }
}

/**
 * Stream head for one machine: the stream incarnation identity, the last
 * allocated position, and the last position the daemon confirmed applied.
 */
export const getHead = query({
  args: { ...SessionIdArg, machineId: v.string() },
  handler: async (ctx, args) => {
    await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const head = await readHeadRow(ctx, args.machineId);
    return {
      streamId: streamIdOf(head),
      seq: head?.seq ?? 0,
      acknowledgedSeq: head?.acknowledgedSeq ?? 0,
    };
  },
});

/**
 * Entries after the daemon cursor, merged across kinds by the shared `seq` and
 * ordered ascending. Both pending and processed rows are returned: the daemon
 * cursor is the authority for what is applied, and task change rows stay after
 * acknowledgement for the same reason. A malformed cursor reads from
 * the start instead of an undefined index position. The head row is read in
 * the same query snapshot, so the page carries the identity it belongs to.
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
    const head = await readHeadRow(ctx, args.machineId);
    const afterSeq = isStreamPosition(args.afterSeq) ? args.afterSeq : 0;
    const limit = clampPageLimit(args.limit);
    const [configRows, commandRows, taskChangeRows] = await Promise.all([
      ctx.db
        .query('chatroomWorkspaceAgentConfigInbox')
        .withIndex('by_machine_seq', (q) => q.eq('machineId', args.machineId).gt('seq', afterSeq))
        .order('asc')
        .take(limit + 1),
      ctx.db
        .query('chatroom_machineCommandInbox')
        .withIndex('by_machine_seq', (q) => q.eq('machineId', args.machineId).gt('seq', afterSeq))
        .order('asc')
        .take(limit + 1),
      ctx.db
        .query('chatroom_machineTaskChanges')
        .withIndex('by_machine_seq', (q) => q.eq('machineId', args.machineId).gt('seq', afterSeq))
        .order('asc')
        .take(limit + 1),
    ]);
    const merged = [
      ...configRows.filter(isNumberedConfigRow).map((row) => toConfigEntry(row)),
      ...commandRows.filter(isNumberedCommandRow).map((row) => toCommandEntry(row)),
      ...taskChangeRows.map((row) => toTaskChangeEntry(row)),
    ].sort((a, b) => a.seq - b.seq);
    return {
      streamId: streamIdOf(head),
      entries: merged.slice(0, limit),
      hasMore: merged.length > limit,
    };
  },
});

/**
 * Advances the acknowledged cursor, monotonically, for a matching stream
 * identity. A requested position beyond the allocated head, or not a
 * non-negative integer, never moves the cursor. An acknowledgement for another
 * stream incarnation changes nothing and returns the current identity. Marks
 * applied configuration rows processed so the legacy inbox stays consistent
 * for older daemons.
 */
export const acknowledge = mutation({
  args: {
    ...SessionIdArg,
    machineId: v.string(),
    streamId: v.union(v.string(), v.null()),
    appliedSeq: v.number(),
  },
  handler: async (ctx, args) => {
    await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const head = await readHeadRow(ctx, args.machineId);
    const currentStreamId = streamIdOf(head);
    const current = head?.acknowledgedSeq ?? 0;
    if (currentStreamId !== args.streamId || head === null) {
      return { streamId: currentStreamId, acknowledgedSeq: current };
    }
    const acknowledgedSeq = nextAcknowledgedSeq(current, args.appliedSeq, head.seq);
    if (acknowledgedSeq !== current) {
      await ctx.db.patch('chatroom_machineActionSeqHeads', head._id, {
        acknowledgedSeq,
        updatedAt: Date.now(),
      });
    }
    await markAppliedConfigRowsProcessed(ctx, args.machineId, acknowledgedSeq);
    await deleteAppliedOrdinaryCommands(ctx, args.machineId, acknowledgedSeq);
    return { streamId: currentStreamId, acknowledgedSeq };
  },
});
