// fallow-ignore-file code-duplication
import { v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { WorkspaceAgentConfigInboxStatus } from '../../src/domain/entities/chatroom-workspace-agent-config-inbox';
import { normalizeWorkingDir } from '../../src/domain/usecase/agent/workspace-match';
import { mutation, query } from '../_generated/server';
import { requireMachineOwner } from '../auth/cli/machineAccess';

/**
 * Pending configuration events, numbered rows in stream order with pre-`seq`
 * rows first. Kept for older daemons and the legacy inbox watch; the daemon
 * stream consumer reads `api.daemon.machineActionStream` instead.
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
