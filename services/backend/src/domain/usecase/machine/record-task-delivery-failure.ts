import { isTaskRoutedToMachine } from './is-task-routed-to-machine';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { syncTaskDeliveryFailure } from '../task/task-delivery-failure-projection';

export type TaskDeliveryFailureReason =
  | 'no_agent_config'
  | 'unsupported_harness'
  | 'injection_not_confirmed'
  | 'task_not_deliverable'
  | 'assigned_elsewhere'
  | 'redelivery_exhausted'
  | 'delivery_retrying';

// fallow-ignore-next-line complexity
export async function recordTaskDeliveryFailure(
  ctx: MutationCtx,
  args: {
    taskId: Id<'chatroom_tasks'>;
    reason: TaskDeliveryFailureReason;
    occurredAt: number;
    machineId: string;
  }
): Promise<{ recorded: boolean }> {
  const task = await ctx.db.get('chatroom_tasks', args.taskId);
  if (!task || !(await isTaskRoutedToMachine(ctx, task, args.machineId))) {
    return { recorded: false };
  }
  // A completed task has nothing left to warn about; refusing here prevents a stale
  // warning from racing task completion.
  if (args.reason === 'delivery_retrying' && task.status === 'completed') {
    return { recorded: false };
  }
  if (task.deliveryFailure?.reason === args.reason) {
    // Self-heals a task whose failure predates the projection backfill.
    await syncTaskDeliveryFailure(ctx, task._id, task.deliveryFailure);
    return { recorded: false };
  }

  const deliveryFailure = { reason: args.reason, occurredAt: args.occurredAt };
  await ctx.db.patch('chatroom_tasks', args.taskId, { deliveryFailure });
  await syncTaskDeliveryFailure(ctx, args.taskId, deliveryFailure);
  return { recorded: true };
}
