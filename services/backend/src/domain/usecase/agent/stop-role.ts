/**
 * Backend half of the role-scoped stop contract.
 *
 * An explicit stop cancels queued start/restart commands for the role on the
 * machine that routes the role and clears the delivery failure record. The
 * daemon owns task status: it releases the role's in-flight tasks locally and
 * projects `pending`, so this use case changes no task status. The placement
 * survives: a stop is not a placement change, so the next start can deliver
 * the pending tasks.
 */

import { AGENT_OPERATION_BUDGET } from './agent-operation-limits';
import { resolveRolePlacement } from './get-role-placement';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { syncTaskDeliveryFailure } from '../task/task-delivery-failure-projection';

/** Statuses whose delivery failure record belongs to the stopped role. */
const TASK_STATUSES_TO_CLEAR_FAILURE = ['pending', 'acknowledged', 'in_progress'] as const;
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

/** Clears the delivery failure record for one role's tasks. */
async function clearRoleTaskDeliveryFailures(
  ctx: MutationCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; normalizedRole: string }
): Promise<void> {
  for (const status of TASK_STATUSES_TO_CLEAR_FAILURE) {
    const tasks = await ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom_status', (q) =>
        q.eq('chatroomId', args.chatroomId).eq('status', status)
      )
      .collect();
    for (const task of tasks) {
      if (task.assignedTo?.toLowerCase() !== args.normalizedRole) continue;
      await clearTaskDeliveryFailure(ctx, task._id);
    }
  }
}

export async function stopRole(
  ctx: MutationCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; role: string; machineId: string }
): Promise<{ cancelledCommands: number }> {
  const normalizedRole = args.role.trim().toLowerCase();
  // A role routed to another machine is not this machine's to stop: its
  // queued commands belong to the placement's machine.
  const target = await resolveRolePlacement(ctx, {
    chatroomId: args.chatroomId,
    role: normalizedRole,
  });
  if (target && target.machineId !== args.machineId) {
    return { cancelledCommands: 0 };
  }
  const cancelledCommands = await cancelRoleCommands(ctx, {
    chatroomId: args.chatroomId,
    machineId: args.machineId,
    normalizedRole,
  });
  await clearRoleTaskDeliveryFailures(ctx, {
    chatroomId: args.chatroomId,
    normalizedRole,
  });
  return { cancelledCommands };
}
