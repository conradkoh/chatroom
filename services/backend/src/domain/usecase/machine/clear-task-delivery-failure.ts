import { isTaskRoutedToMachine } from './is-task-routed-to-machine';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { authorizeRoomOwnerMachine } from '../agent/room-owner-machine';
import {
  readTaskDeliveryFailure,
  removeTaskDeliveryFailure,
  syncTaskDeliveryFailure,
} from '../task/task-delivery-failure-projection';

type ClearableDeliveryFailureReason = 'task_not_deliverable' | 'delivery_retrying';

/**
 * An unconditional clear resolves transport failures only. A `delivery_retrying`
 * warning is resolved solely by an explicit clear: a successful injection is not a
 * successful turn, so an unconditional clear would flap the warning on every retry.
 */
function hasExpectedFailureReason(
  reason: string,
  expectedReason: ClearableDeliveryFailureReason | undefined
): boolean {
  if (expectedReason === undefined) return reason !== 'delivery_retrying';
  return reason === expectedReason;
}

/**
 * The daemon clears after every delivery and almost every call finds nothing to clear, so
 * the `chatroom_taskDeliveryFailures` projection answers "is there a matching failure?"
 * without reading the task, its launch requests or the team structure. The task is read
 * only when the projection claims a matching failure; task truth then decides, and drift
 * (deleted task, cleared field, different reason) is repaired before returning — but only
 * after the projection's reason has passed the expected-reason check, so a row whose
 * reason matches neither the task's nor `expectedReason` returns `{ cleared: false }`
 * un-repaired.
 */
// fallow-ignore-next-line complexity
export async function clearTaskDeliveryFailure(
  ctx: MutationCtx,
  args: {
    taskId: Id<'chatroom_tasks'>;
    machineId: string;
    expectedReason?: ClearableDeliveryFailureReason | undefined;
    /** Authenticated owner; the task's own room and machine must both be theirs. */
    actorUserId: Id<'users'>;
  }
): Promise<{ cleared: boolean }> {
  // Gate on the task's actual room before reading or clearing either the raw or
  // projected failure. Absent and foreign share one result. A deleted task has
  // no room to authorize; its machine-owned projection drift is still repaired
  // below without touching task state.
  const task = await ctx.db.get('chatroom_tasks', args.taskId);
  if (task) {
    const scope = await authorizeRoomOwnerMachine(ctx, {
      actorUserId: args.actorUserId,
      machineId: args.machineId,
      chatroomId: task.chatroomId,
    });
    if (!scope) return { cleared: false };
  }

  const projected = await readTaskDeliveryFailure(ctx, args.taskId);
  if (!projected || !hasExpectedFailureReason(projected.reason, args.expectedReason)) {
    return { cleared: false };
  }

  const failure = task?.deliveryFailure;
  if (!task || !failure || !hasExpectedFailureReason(failure.reason, args.expectedReason)) {
    await syncTaskDeliveryFailure(ctx, args.taskId, failure);
    return { cleared: false };
  }
  if (!(await isTaskRoutedToMachine(ctx, task, args.machineId))) return { cleared: false };

  await ctx.db.patch('chatroom_tasks', args.taskId, { deliveryFailure: undefined });
  await removeTaskDeliveryFailure(ctx, projected);
  return { cleared: true };
}
