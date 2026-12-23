/**
 * Backend half of the role-scoped stop contract.
 *
 * An explicit stop cancels queued start/restart commands for the role on the
 * machine that routes the role, releases in-flight tasks to `pending`, and
 * clears the delivery failure record. The placement survives: a stop is not a
 * placement change, so the next start can deliver the pending tasks.
 */

import { AGENT_OPERATION_BUDGET } from './agent-operation-limits';
import { resolveRolePlacement } from './get-role-placement';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { releaseTaskAfterTurnFailure } from '../task/release-task-after-turn-failure';
import { syncTaskDeliveryFailure } from '../task/task-delivery-failure-projection';

type TaskStatusToReset = 'pending' | 'acknowledged' | 'in_progress';

const TASK_STATUSES_TO_RESET: readonly TaskStatusToReset[] = [
  'pending',
  'acknowledged',
  'in_progress',
];
const RELEASABLE_STATUSES: ReadonlySet<TaskStatusToReset> = new Set([
  'acknowledged',
  'in_progress',
]);
const COMMAND_STATUSES_TO_CANCEL = ['pending', 'processing'] as const;

type MachineCommand = Doc<'chatroom_machineCommandInbox'>['command'];

function isRoleStartOrRestartCommand(
  command: MachineCommand,
  chatroomId: Id<'chatroom_rooms'>,
  normalizedRole: string
): boolean {
  if (command.type !== 'agent.requestStart' && command.type !== 'agent.restart') return false;
  return command.chatroomId === chatroomId && command.role.trim().toLowerCase() === normalizedRole;
}

/** Cancels queued start and restart commands for one role on the machine. */
async function cancelRoleCommands(
  ctx: MutationCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; machineId: string; normalizedRole: string }
): Promise<number> {
  let cancelledCommands = 0;
  for (const status of COMMAND_STATUSES_TO_CANCEL) {
    const rows = await ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_machine_status_deadline', (q) =>
        q.eq('machineId', args.machineId).eq('status', status)
      )
      .take(AGENT_OPERATION_BUDGET.commands);
    for (const row of rows) {
      // A stream-numbered row is delivered in `seq` order; deleting it would
      // leave a stream gap. A stop applied after a start supersedes the start on
      // the daemon, so the legacy scan keeps only unnumbered rows.
      if (row.seq !== undefined) continue;
      if (!isRoleStartOrRestartCommand(row.command, args.chatroomId, args.normalizedRole)) continue;
      await ctx.db.delete('chatroom_machineCommandInbox', row._id);
      cancelledCommands += 1;
    }
  }
  return cancelledCommands;
}

/** Clears a task's delivery failure and repairs the projection row. */
async function clearTaskDeliveryFailure(
  ctx: MutationCtx,
  taskId: Id<'chatroom_tasks'>
): Promise<void> {
  const current = await ctx.db.get('chatroom_tasks', taskId);
  if (current?.deliveryFailure) {
    await ctx.db.patch('chatroom_tasks', taskId, { deliveryFailure: undefined });
  }
  // Repairs projection drift too: absence means "no delivery failure".
  await syncTaskDeliveryFailure(ctx, taskId, undefined);
}

/** Resets one role-assigned task; returns 1 when it released an in-flight task. */
async function resetRoleTask(
  ctx: MutationCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    assignedTo: string;
    taskId: Id<'chatroom_tasks'>;
    releasable: boolean;
  }
): Promise<number> {
  let released = 0;
  if (args.releasable) {
    const result = await releaseTaskAfterTurnFailure(ctx, {
      chatroomId: args.chatroomId,
      role: args.assignedTo,
      taskId: args.taskId,
    });
    released = result.released ? 1 : 0;
  }
  await clearTaskDeliveryFailure(ctx, args.taskId);
  return released;
}

/** Releases one role's in-flight tasks and clears its active delivery failures. */
async function resetRoleTasks(
  ctx: MutationCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; normalizedRole: string }
): Promise<number> {
  let released = 0;
  for (const status of TASK_STATUSES_TO_RESET) {
    const tasks = await ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom_status', (q) =>
        q.eq('chatroomId', args.chatroomId).eq('status', status)
      )
      .collect();
    for (const task of tasks) {
      const assignedTo = task.assignedTo;
      if (assignedTo?.toLowerCase() !== args.normalizedRole) continue;
      released += await resetRoleTask(ctx, {
        chatroomId: args.chatroomId,
        assignedTo,
        taskId: task._id,
        releasable: RELEASABLE_STATUSES.has(status),
      });
    }
  }
  return released;
}

export async function stopRole(
  ctx: MutationCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; role: string; machineId: string }
): Promise<{ released: number; cancelledCommands: number }> {
  const normalizedRole = args.role.trim().toLowerCase();
  // A role routed to another machine is not this machine's to stop: its
  // queued commands and in-flight tasks belong to the placement's machine.
  const target = await resolveRolePlacement(ctx, {
    chatroomId: args.chatroomId,
    role: normalizedRole,
  });
  if (target && target.machineId !== args.machineId) {
    return { released: 0, cancelledCommands: 0 };
  }
  const cancelledCommands = await cancelRoleCommands(ctx, {
    chatroomId: args.chatroomId,
    machineId: args.machineId,
    normalizedRole,
  });
  const released = await resetRoleTasks(ctx, {
    chatroomId: args.chatroomId,
    normalizedRole,
  });
  return { released, cancelledCommands };
}
