/**
 * Release in-flight tasks for a role back to `pending` with cleared claim fields
 * so get-next-task can reclaim immediately (no RECOVERY_GRACE_PERIOD_MS block on
 * acknowledgedAt).
 *
 * Callers are team-switch flows (open question 2). The `agent.exited`
 * lifecycle fact no longer triggers a release — see `onAgentExited` (R1/R2).
 *
 * Both team-switch reroute paths keep `chatroom_activeTaskHeaders` equal to the
 * patched task row, because `updateTeam` reroutes work without a daemon nudge.
 */

import { syncActiveTaskHeader } from './active-task-header';
import { transitionTask } from './transition-task';
import { writeTaskStatusSignals } from './write-task-status-signals';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { withActiveTeamStructure } from '../../../../convex/lib/chatroomTeam';
import type { TaskStatus } from '../../../../convex/lib/taskStateMachine';
import { listChatroomTasksByStatus } from '../../entities/list-chatroom-tasks-by-status';
import { getTeamEntryPoint } from '../../entities/team';

const RELEASE_FROM_STATUSES: TaskStatus[] = ['acknowledged', 'in_progress'];

/** Builds the role filter for in-flight task release: no filter matches all. */
function makeRoleFilter(assignedTo?: string | undefined) {
  if (!assignedTo) return () => true;
  const normalized = assignedTo.toLowerCase();
  return (task: { assignedTo?: string | undefined }) =>
    task.assignedTo?.toLowerCase() === normalized;
}

/**
 * Transitions every acknowledged/in_progress task (optionally filtered to one
 * assigned role) back to `pending`. Trigger and overrides are caller-owned:
 * plain releases clear nothing, team-switch reassignments pass
 * `{ assignedTo: entryPoint }`.
 */
export async function transitionInFlightTasksToPending(
  ctx: MutationCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    trigger: string;
    assignedTo?: string | undefined;
    overrides?: Parameters<typeof transitionTask>[4];
    /** Bind writes to a preflight-validated set (team switch). */
    validatedTaskIds?: ReadonlySet<Id<'chatroom_tasks'>> | undefined;
    /**
     * Suppress the daemon `TaskUpdated` nudge (team switch). The
     * `chatroom_activeTaskHeaders` projection still follows the task row.
     */
    skipWorkspaceTaskInbox?: boolean | undefined;
  }
): Promise<number> {
  const matchesRole = makeRoleFilter(args.assignedTo);
  let released = 0;

  for (const status of RELEASE_FROM_STATUSES) {
    const tasks = await listChatroomTasksByStatus(ctx, args.chatroomId, status);

    for (const task of tasks) {
      if (!matchesRole(task)) continue;
      if (args.validatedTaskIds && !args.validatedTaskIds.has(task._id)) continue;
      await transitionTask(ctx, task._id, 'pending', args.trigger, args.overrides, {
        skipAgentStatusUpdate: true,
        skipWorkspaceTaskInbox: args.skipWorkspaceTaskInbox ?? false,
      });
      released++;
    }
  }

  return released;
}

/**
 * Reassign all in-flight tasks to the chatroom's current team entry point on team switch.
 * Called from updateTeam after the new team fields are persisted.
 */
export async function reassignInFlightTasksOnTeamSwitch(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  options?: { validatedTaskIds?: readonly Id<'chatroom_tasks'>[] | undefined }
): Promise<number> {
  const rawChatroom = await ctx.db.get('chatroom_rooms', chatroomId);
  if (!rawChatroom) return 0;
  const chatroom = await withActiveTeamStructure(ctx, rawChatroom);

  const entryPoint = getTeamEntryPoint(chatroom);
  if (!entryPoint) return 0;

  const normalizedEntry = entryPoint.toLowerCase();
  const validated = options?.validatedTaskIds ? new Set(options.validatedTaskIds) : undefined;
  let reassigned = 0;

  // Acknowledged / in_progress → pending, reassigned to the new entry point.
  reassigned += await transitionInFlightTasksToPending(ctx, {
    chatroomId,
    trigger: 'reassignTaskOnTeamSwitch',
    overrides: { assignedTo: entryPoint },
    validatedTaskIds: validated,
    skipWorkspaceTaskInbox: true,
  });

  // Already-pending tasks assigned to a now-stale role. transitionTask's no-op
  // guard (currentStatus === newStatus) prevents it from updating assignedTo here,
  // so patch directly. The new entry point's get-next-task (claimTask) filters
  // pending tasks by assignedTo and will surface these. Tasks already targeting
  // the entry point (or unassigned, which resolve to it dynamically) are skipped.
  const pendingTasks = await ctx.db
    .query('chatroom_tasks')
    .withIndex('by_chatroom_status', (q) => q.eq('chatroomId', chatroomId).eq('status', 'pending'))
    .collect();

  for (const task of pendingTasks) {
    if (validated && !validated.has(task._id)) continue;
    if (!task.assignedTo) continue;
    if (task.assignedTo.toLowerCase() === normalizedEntry) continue;
    await ctx.db.patch('chatroom_tasks', task._id, {
      assignedTo: entryPoint,
      updatedAt: Date.now(),
    });
    const reassignedTask = await ctx.db.get('chatroom_tasks', task._id);
    if (reassignedTask) {
      // This path bypasses transitionTask, so it must sync the projection
      // itself. Without it the header still names the departed role and the
      // room loses the stuck verdict.
      await syncActiveTaskHeader(ctx, reassignedTask);
      // The switch must not nudge the daemon; keep the timeline signal only.
      await writeTaskStatusSignals(ctx, reassignedTask);
    }
    reassigned++;
  }

  return reassigned;
}

/**
 * Reassign in-flight tasks for the exiting role to the new team entry point.
 * Used when recordAgentExited runs with stopReason `platform.team_switch`.
 */
export async function reassignTasksOnTeamSwitch(
  ctx: MutationCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; role: string }
): Promise<number> {
  const rawChatroom = await ctx.db.get('chatroom_rooms', args.chatroomId);
  if (!rawChatroom) return 0;
  const chatroom = await withActiveTeamStructure(ctx, rawChatroom);

  const entryPoint = getTeamEntryPoint(chatroom);
  if (!entryPoint) return 0;

  return transitionInFlightTasksToPending(ctx, {
    chatroomId: args.chatroomId,
    trigger: 'reassignTaskOnTeamSwitch',
    assignedTo: args.role,
    overrides: { assignedTo: entryPoint },
  });
}
