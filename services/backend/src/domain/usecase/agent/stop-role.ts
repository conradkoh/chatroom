/**
 * Backend half of the role-scoped stop contract.
 *
 * An explicit stop cancels queued start/restart commands for the role on the
 * machine, releases in-flight tasks to `pending`, and clears the delivery
 * failure record. The launch request (and, after P2, the placement) survives:
 * a stop is not a placement change, so the next start can deliver the
 * pending tasks.
 */

import { AGENT_OPERATION_BUDGET } from './agent-operation-limits';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { releaseTaskAfterTurnFailure } from '../task/release-task-after-turn-failure';
import { syncTaskDeliveryFailure } from '../task/task-delivery-failure-projection';

const TASK_STATUSES_TO_RESET = ['pending', 'acknowledged', 'in_progress'] as const;
const COMMAND_STATUSES_TO_CANCEL = ['pending', 'processing'] as const;

function isRoleCommandForChatroom(
  command: { type: string; chatroomId: Id<'chatroom_rooms'>; role: string },
  chatroomId: Id<'chatroom_rooms'>,
  normalizedRole: string
): boolean {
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
      const command = row.command;
      if (
        (command.type !== 'agent.requestStart' && command.type !== 'agent.restart') ||
        !isRoleCommandForChatroom(command, args.chatroomId, args.normalizedRole)
      ) {
        continue;
      }
      await ctx.db.delete('chatroom_machineCommandInbox', row._id);
      cancelledCommands += 1;
    }
  }
  return cancelledCommands;
}

/** Releases one role's in-flight tasks and clears its active delivery failures. */
async function resetRoleTasks(
  ctx: MutationCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; role: string; normalizedRole: string }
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
      if (task.assignedTo?.toLowerCase() !== args.normalizedRole) continue;
      if (status === 'acknowledged' || status === 'in_progress') {
        const result = await releaseTaskAfterTurnFailure(ctx, {
          chatroomId: args.chatroomId,
          role: task.assignedTo ?? args.role,
          taskId: task._id,
        });
        if (result.released) released += 1;
      }
      const current = await ctx.db.get('chatroom_tasks', task._id);
      if (current?.deliveryFailure) {
        await ctx.db.patch('chatroom_tasks', task._id, { deliveryFailure: undefined });
      }
      // Repairs projection drift too: absence means "no delivery failure".
      await syncTaskDeliveryFailure(ctx, task._id, undefined);
    }
  }
  return released;
}

export async function stopRole(
  ctx: MutationCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; role: string; machineId: string }
): Promise<{ released: number; cancelledCommands: number }> {
  const normalizedRole = args.role.trim().toLowerCase();
  const cancelledCommands = await cancelRoleCommands(ctx, {
    chatroomId: args.chatroomId,
    machineId: args.machineId,
    normalizedRole,
  });
  const released = await resetRoleTasks(ctx, {
    chatroomId: args.chatroomId,
    role: args.role,
    normalizedRole,
  });
  return { released, cancelledCommands };
}
