import { isTaskRoutedToMachine } from './is-task-routed-to-machine';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import type { TaskSyncFailureReason } from '../../entities/task-projection';
import { authorizeRoomOwnerMachine } from '../agent/room-owner-machine';

// fallow-ignore-next-line complexity
export async function clearTaskSyncFailure(
  ctx: MutationCtx,
  args: {
    taskId: Id<'chatroom_tasks'>;
    machineId: string;
    expectedReason?: TaskSyncFailureReason | undefined;
    expectedFirstFailureAt?: number | undefined;
    actorUserId: Id<'users'>;
  }
): Promise<{ cleared: boolean }> {
  const task = await ctx.db.get('chatroom_tasks', args.taskId);
  if (!task) return { cleared: false };
  const scope = await authorizeRoomOwnerMachine(ctx, {
    actorUserId: args.actorUserId,
    machineId: args.machineId,
    chatroomId: task.chatroomId,
  });
  if (!scope) return { cleared: false };
  const failure = task.syncFailure;
  if (failure === undefined) return { cleared: false };
  if (args.expectedReason !== undefined && failure.reason !== args.expectedReason) {
    return { cleared: false };
  }
  if (
    args.expectedFirstFailureAt !== undefined &&
    failure.firstFailureAt !== args.expectedFirstFailureAt
  ) {
    return { cleared: false };
  }
  if (!(await isTaskRoutedToMachine(ctx, task, args.machineId))) return { cleared: false };
  await ctx.db.patch('chatroom_tasks', task._id, { syncFailure: undefined });
  return { cleared: true };
}
