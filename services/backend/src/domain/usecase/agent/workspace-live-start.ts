/**
 * Shared workspace-exact liveness for the favourites preview and confirmation.
 *
 * A projected status row is not the only way a slot can be starting: a queued
 * pending/processing start or restart has no projection yet. Both surfaces must
 * classify that slot as starting or a user confirmation can invalidate the
 * command the daemon is about to run.
 */

import { AGENT_OPERATION_BUDGET, operationLimitError } from './agent-operation-limits';
import { normalizeWorkingDir } from './workspace-match';
import { classifyWorkspaceRoleStatus } from './workspace-role-status';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';

type DbCtx = QueryCtx | MutationCtx;

export interface LiveStartSet {
  has(input: { role: string; machineId: string; workingDir: string }): boolean;
}

function liveStartKey(role: string, machineId: string, workingDir: string): string {
  return `${role.trim().toLowerCase()}|${machineId}|${normalizeWorkingDir(workingDir)}`;
}

/**
 * One bounded read per machine; unexpired pending/processing `agent.requestStart`
 * and `agent.restart` for this chatroom. The total across machines and statuses
 * is capped, so an oversized inbox throws the typed limit error instead of
 * scanning without bound.
 */
// fallow-ignore-next-line complexity
export async function loadLiveStartCommands(
  ctx: DbCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; machineIds: readonly string[]; now?: number }
): Promise<LiveStartSet> {
  const now = args.now ?? Date.now();
  const keys = new Set<string>();
  let examined = 0;
  for (const machineId of new Set(args.machineIds)) {
    for (const status of ['pending', 'processing'] as const) {
      const rows = await ctx.db
        .query('chatroom_machineCommandInbox')
        .withIndex('by_machine_status_deadline', (q) =>
          q.eq('machineId', machineId).eq('status', status).gt('deadline', now)
        )
        .take(AGENT_OPERATION_BUDGET.commands - examined + 1);
      examined += rows.length;
      if (examined > AGENT_OPERATION_BUDGET.commands) throw operationLimitError('command');
      for (const row of rows) {
        if (row.command.type !== 'agent.requestStart' && row.command.type !== 'agent.restart')
          continue;
        if (row.command.chatroomId !== args.chatroomId) continue;
        keys.add(liveStartKey(row.command.role, machineId, row.command.workingDir));
      }
    }
  }
  return {
    has: (input) => keys.has(liveStartKey(input.role, input.machineId, input.workingDir)),
  };
}

/** online|stopping per the status projection OR a live queued start/restart. */
export function isSlotLiveOrStarting(input: {
  statusRows: readonly Doc<'chatroom_agentRoleStatusReadModel'>[];
  liveStarts: LiveStartSet;
  role: string;
  workspaceId: Id<'chatroom_workspaces'>;
  machineId: string;
  workingDir: string;
}): boolean {
  if (
    classifyWorkspaceRoleStatus({
      statusRows: input.statusRows,
      role: input.role,
      workspaceId: input.workspaceId,
      machineId: input.machineId,
      workingDir: input.workingDir,
    }) !== null
  ) {
    return true;
  }
  return input.liveStarts.has({
    role: input.role,
    machineId: input.machineId,
    workingDir: input.workingDir,
  });
}
