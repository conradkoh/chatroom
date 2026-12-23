/**
 * Shared queued-start dedup for the favourites plan and confirmation.
 *
 * A projected status row is not matched here: liveness belongs to the daemon.
 * A queued pending or processing start/restart command has no projection yet, so
 * both surfaces still see it and can deduplicate against it.
 */

import { AGENT_OPERATION_BUDGET, operationLimitError } from './agent-operation-limits';
import { normalizeWorkingDir } from './workspace-match';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';

type DbCtx = QueryCtx | MutationCtx;

export interface LiveStartCommand {
  commandId: Id<'chatroom_machineCommandInbox'>;
  type: 'agent.requestStart' | 'agent.restart';
}

export interface LiveStartSet {
  has(input: { role: string; machineId: string; workingDir: string }): boolean;
  /** The live start/restart command already covering this exact slot. */
  find(input: { role: string; machineId: string; workingDir: string }): LiveStartCommand | null;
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
/**
 * One bounded read per machine/status returning the live rows themselves. The
 * total is capped, so an oversized inbox throws the typed limit error before
 * the caller can enqueue anything. Callers that also need command dedup carry
 * these rows into admission instead of re-reading (an overflow must never be
 * mistaken for "no match").
 */
// fallow-ignore-next-line complexity
export async function loadLiveStartCommandRows(
  ctx: DbCtx,
  args: { machineIds: readonly string[]; now?: number }
): Promise<Doc<'chatroom_machineCommandInbox'>[]> {
  const now = args.now ?? Date.now();
  const rows: Doc<'chatroom_machineCommandInbox'>[] = [];
  let examined = 0;
  for (const machineId of new Set(args.machineIds)) {
    for (const status of ['pending', 'processing'] as const) {
      const batch = await ctx.db
        .query('chatroom_machineCommandInbox')
        .withIndex('by_machine_status_deadline', (q) =>
          q.eq('machineId', machineId).eq('status', status).gt('deadline', now)
        )
        .take(AGENT_OPERATION_BUDGET.commands - examined + 1);
      examined += batch.length;
      if (examined > AGENT_OPERATION_BUDGET.commands) throw operationLimitError('command');
      rows.push(...batch);
    }
  }
  return rows;
}

/** Derives the exact-slot live-start index from a bounded row set. */
// fallow-ignore-next-line complexity
export function buildLiveStartSet(
  rows: readonly Doc<'chatroom_machineCommandInbox'>[],
  chatroomId: Id<'chatroom_rooms'>
): LiveStartSet {
  const commands = new Map<string, LiveStartCommand>();
  for (const row of rows) {
    const { command } = row;
    if (command.type !== 'agent.requestStart' && command.type !== 'agent.restart') continue;
    if (command.chatroomId !== chatroomId) continue;
    commands.set(liveStartKey(command.role, row.machineId, command.workingDir), {
      commandId: row._id,
      type: command.type,
    });
  }
  return {
    has: (input) => commands.has(liveStartKey(input.role, input.machineId, input.workingDir)),
    find: (input) =>
      commands.get(liveStartKey(input.role, input.machineId, input.workingDir)) ?? null,
  };
}

export async function loadLiveStartCommands(
  ctx: DbCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; machineIds: readonly string[]; now?: number }
): Promise<LiveStartSet> {
  const rows = await loadLiveStartCommandRows(ctx, args);
  return buildLiveStartSet(rows, args.chatroomId);
}

/** True when a queued start or restart already covers this exact slot. */
export function isSlotStarting(input: {
  liveStarts: LiveStartSet;
  role: string;
  machineId: string;
  workingDir: string;
}): boolean {
  return input.liveStarts.has({
    role: input.role,
    machineId: input.machineId,
    workingDir: input.workingDir,
  });
}
