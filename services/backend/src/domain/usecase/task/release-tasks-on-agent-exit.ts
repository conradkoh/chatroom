/**
 * Release in-flight tasks for a role back to `pending` with cleared claim fields
 * so get-next-task can reclaim immediately (no RECOVERY_GRACE_PERIOD_MS block on
 * acknowledgedAt).
 *
 * Callers are daemon-shutdown release flows. Team-switch reassignment is
 * daemon-owned: the daemon applies the `team_switch` action and projects the
 * new assignee. The `agent.exited` lifecycle fact no longer triggers a release
 * — see `onAgentExited` (R1/R2).
 */

import { transitionTask } from './transition-task';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import type { TaskStatus } from '../../../../convex/lib/taskStateMachine';
import { listChatroomTasksByStatus } from '../../entities/list-chatroom-tasks-by-status';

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
 * assigned role) back to `pending`.
 */
export async function transitionInFlightTasksToPending(
  ctx: MutationCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    trigger: string;
    assignedTo?: string | undefined;
  }
): Promise<number> {
  const matchesRole = makeRoleFilter(args.assignedTo);
  let released = 0;

  for (const status of RELEASE_FROM_STATUSES) {
    const tasks = await listChatroomTasksByStatus(ctx, args.chatroomId, status);

    for (const task of tasks) {
      if (!matchesRole(task)) continue;
      await transitionTask(ctx, task._id, 'pending', args.trigger, undefined, {
        skipAgentStatusUpdate: true,
      });
      released++;
    }
  }

  return released;
}
