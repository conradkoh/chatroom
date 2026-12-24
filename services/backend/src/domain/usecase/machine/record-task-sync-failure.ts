import { isTaskRoutedToMachine } from './is-task-routed-to-machine';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import {
  TASK_SYNC_FAILURE_ERROR_MAX_LENGTH,
  isValidTaskProjectionRevision,
  type TaskProjectionStatus,
  type TaskSyncFailure,
} from '../../entities/task-projection';
import { authorizeRoomOwnerMachine } from '../agent/room-owner-machine';

// fallow-ignore-next-line complexity
export async function recordTaskSyncFailure(
  ctx: MutationCtx,
  args: {
    taskId: Id<'chatroom_tasks'>;
    failure: TaskSyncFailure;
    revision: number;
    daemonStatus: TaskProjectionStatus;
    machineId: string;
    actorUserId: Id<'users'>;
  }
): Promise<{ recorded: boolean }> {
  if (!isValidTaskProjectionRevision(args.revision)) return { recorded: false };
  const task = await ctx.db.get('chatroom_tasks', args.taskId);
  if (!task) return { recorded: false };
  const scope = await authorizeRoomOwnerMachine(ctx, {
    actorUserId: args.actorUserId,
    machineId: args.machineId,
    chatroomId: task.chatroomId,
  });
  if (!scope) return { recorded: false };
  if (task.updatedAt >= args.revision) return { recorded: false };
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
