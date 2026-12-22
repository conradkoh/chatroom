// fallow-ignore-file code-duplication
import { v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { WorkspaceAgentConfigInboxStatus } from '../../src/domain/entities/chatroom-workspace-agent-config-inbox';
import { normalizeWorkingDir } from '../../src/domain/usecase/agent/workspace-match';
import { mutation, query } from '../_generated/server';
import { requireMachineOwner } from '../auth/cli/machineAccess';

/**
 * Pending configuration events, numbered rows in stream order with pre-`seq`
 * rows first. Kept for older daemons and the inbox watch; the cursor sync
 * uses `listAfterSeq` and `getHead`.
 */
export const listPending = query({
  args: { ...SessionIdArg, machineId: v.string() },
  handler: async (ctx, args) => {
    await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const pending = WorkspaceAgentConfigInboxStatus.Pending;
    return await ctx.db
      .query('chatroomWorkspaceAgentConfigInbox')
      .withIndex('by_machine_status_seq', (q) =>
        q.eq('machineId', args.machineId).eq('status', pending)
      )
      .order('asc')
      .collect();
  },
});

/**
 * Configuration stream entries after the daemon cursor, in `seq` order. Both
 * pending and processed rows are returned: the daemon cursor is the authority
 * for what is applied, so a row an earlier daemon acknowledged is still applied.
 * Rows written before `seq` existed are not in the range; `listLatest` carries
 * them for the daemon's first-boot seed.
 */
export const listAfterSeq = query({
  args: { ...SessionIdArg, machineId: v.string(), afterSeq: v.number() },
  handler: async (ctx, args) => {
    await requireMachineOwner(ctx, args.sessionId, args.machineId);
    return await ctx.db
      .query('chatroomWorkspaceAgentConfigInbox')
      .withIndex('by_machine_seq', (q) =>
        q.eq('machineId', args.machineId).gt('seq', args.afterSeq)
      )
      .order('asc')
      .collect();
  },
});

/** The stream head position for one machine, or 0 when no configuration event was written. */
export const getHead = query({
  args: { ...SessionIdArg, machineId: v.string() },
  handler: async (ctx, args) => {
    await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const head = await ctx.db
      .query('chatroom_machineActionSeqHeads')
      .withIndex('by_machineId', (q) => q.eq('machineId', args.machineId))
      .first();
    return head?.seq ?? 0;
  },
});

/**
 * Marks every numbered pending configuration event at or below one applied
 * cursor as processed. Rows written before `seq` existed have no position;
 * the index holds them with an undefined `seq`, which every `lte` bound
 * matches, so this skips them. The daemon's legacy seed acknowledges a
 * pre-`seq` row with `markProcessed` instead.
 */
export const acknowledgeApplied = mutation({
  args: { ...SessionIdArg, machineId: v.string(), appliedSeq: v.number() },
  handler: async (ctx, args) => {
    await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const pending = WorkspaceAgentConfigInboxStatus.Pending;
    const rows = await ctx.db
      .query('chatroomWorkspaceAgentConfigInbox')
      .withIndex('by_machine_status_seq', (q) =>
        q.eq('machineId', args.machineId).eq('status', pending).lte('seq', args.appliedSeq)
      )
      .collect();
    const applicable = rows.filter(
      (row) => typeof row.seq === 'number' && row.seq <= args.appliedSeq
    );
    const processedAt = Date.now();
    for (const row of applicable) {
      await ctx.db.patch('chatroomWorkspaceAgentConfigInbox', row._id, {
        status: WorkspaceAgentConfigInboxStatus.Processed,
        processedAt,
      });
    }
    return { processed: applicable.length };
  },
});

/**
 * One processed event per workspace slot (room + normalized role + normalized
 * directory). Kept for older daemons and for the daemon's first-boot seed of
 * rows written before `seq` existed.
 */
export const listLatest = query({
  args: { ...SessionIdArg, machineId: v.string() },
  handler: async (ctx, args) => {
    await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const rows = await ctx.db
      .query('chatroomWorkspaceAgentConfigInbox')
      .withIndex('by_machine_status_createdAt', (q) =>
        q.eq('machineId', args.machineId).eq('status', WorkspaceAgentConfigInboxStatus.Processed)
      )
      .order('desc')
      .collect();
    // One processed event per workspace slot (room + normalized role +
    // normalized directory). Deduplicating by role alone dropped every
    // directory but one, so a restarted daemon could treat a valid saved
    // config as removed.
    const latest = new Map<string, (typeof rows)[number]>();
    for (const row of rows) {
      const key = [
        row.chatroomId,
        row.role.trim().toLowerCase(),
        normalizeWorkingDir(row.workingDir),
      ].join('|');
      if (!latest.has(key)) latest.set(key, row);
    }
    return [...latest.values()];
  },
});

/** Marks one event processed. Kept for older daemons and pre-`seq` rows. */
export const markProcessed = mutation({
  args: {
    ...SessionIdArg,
    machineId: v.string(),
    eventId: v.id('chatroomWorkspaceAgentConfigInbox'),
  },
  handler: async (ctx, args) => {
    await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const event = await ctx.db.get('chatroomWorkspaceAgentConfigInbox', args.eventId);
    if (!event || event.machineId !== args.machineId) return { processed: false };
    if (event.status === WorkspaceAgentConfigInboxStatus.Processed) return { processed: false };
    await ctx.db.patch('chatroomWorkspaceAgentConfigInbox', args.eventId, {
      status: WorkspaceAgentConfigInboxStatus.Processed,
      processedAt: Date.now(),
    });
    return { processed: true };
  },
});
