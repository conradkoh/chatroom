import { isTaskRoutedToMachine } from './is-task-routed-to-machine';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import {
  TASK_SYNC_FAILURE_ERROR_MAX_LENGTH,
  isValidTaskProjectionOrder,
  type TaskProjectionOrder,
  type TaskProjectionStatus,
  type TaskSyncFailure,
} from '../../entities/task-projection';
import { authorizeRoomOwnerMachine } from '../agent/room-owner-machine';

/** True when the fact position is already applied to the row in the same journal. */
function isAppliedOrBehind(
  projectionOrder: TaskProjectionOrder | undefined,
  order: TaskProjectionOrder
): boolean {
  if (projectionOrder === undefined) return false;
  if (projectionOrder.journalId !== order.journalId) return false;
  return projectionOrder.sequence >= order.sequence;
}

// fallow-ignore-next-line complexity
export async function recordTaskSyncFailure(
  ctx: MutationCtx,
  args: {
    taskId: Id<'chatroom_tasks'>;
    failure: TaskSyncFailure;
    order: TaskProjectionOrder;
    daemonStatus: TaskProjectionStatus;
    machineId: string;
    actorUserId: Id<'users'>;
  }
): Promise<{ recorded: boolean }> {
  if (!isValidTaskProjectionOrder(args.order)) return { recorded: false };
  const task = await ctx.db.get('chatroom_tasks', args.taskId);
  if (!task) return { recorded: false };
  const scope = await authorizeRoomOwnerMachine(ctx, {
    actorUserId: args.actorUserId,
    machineId: args.machineId,
    chatroomId: task.chatroomId,
  });
  if (!scope) return { recorded: false };
  if (isAppliedOrBehind(task.projectionOrder, args.order)) return { recorded: false };
  if (!(await isTaskRoutedToMachine(ctx, task, args.machineId))) return { recorded: false };

  if (args.failure.reason === 'superseded') {
    if (task.status === args.daemonStatus) {
      if (task.syncFailure !== undefined) {
        await ctx.db.patch('chatroom_tasks', task._id, { syncFailure: undefined });
      }
      return { recorded: false };
    }
    await ctx.db.patch('chatroom_tasks', task._id, {
      syncFailure: {
        ...args.failure,
        error: `Convex status ${task.status} differs from daemon status ${args.daemonStatus}`,
      },
    });
    return { recorded: true };
  }

  await ctx.db.patch('chatroom_tasks', task._id, {
    syncFailure: {
      ...args.failure,
      error: args.failure.error.slice(0, TASK_SYNC_FAILURE_ERROR_MAX_LENGTH),
    },
  });
  return { recorded: true };
}
