/**
 * Delivery-failure projection.
 *
 * `chatroom_taskDeliveryFailures` holds one ~60-byte row per task whose
 * `chatroom_tasks.deliveryFailure` is set, so `daemon/taskStatus:clearDeliveryFailure` can
 * answer "is there a matching failure?" without reading the full task document — the task
 * row carries `content` and an optional `taskEnvelope`, and the daemon clears about three
 * times per delivered task, almost always finding nothing.
 *
 * This module is the ONLY writer of that table.
 *
 * Invariant F1: a row for task T exists iff `T.deliveryFailure` is set, and
 * `row.reason === T.deliveryFailure.reason`. Absence means "no delivery failure" and is
 * authoritative — never fall back to reading the task when the row is absent.
 *
 * Lifecycle: written in the same mutation as the source write (`recordTaskDeliveryFailure`
 * sets it, `clearTaskDeliveryFailure` deletes it), seeded by the `backfillTaskDeliveryFailures`
 * migration, and repaired by a clear that finds the projection and the task disagree. A task
 * deleted elsewhere leaves at most a tiny orphan row, which the next clear repairs.
 * `chatroom_tasks.deliveryFailure` stays the source of truth.
 */

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';

export type TaskDeliveryFailure = NonNullable<Doc<'chatroom_tasks'>['deliveryFailure']>;

/** The projected failure for a task, or null when the task has none. */
export function readTaskDeliveryFailure(
  ctx: QueryCtx | MutationCtx,
  taskId: Id<'chatroom_tasks'>
): Promise<Doc<'chatroom_taskDeliveryFailures'> | null> {
  return ctx.db
    .query('chatroom_taskDeliveryFailures')
    .withIndex('by_taskId', (q) => q.eq('taskId', taskId))
    .first();
}

/** Inserts the row, or patches its reason when it differs; writes nothing when equal. */
async function upsertProjectionRow(
  ctx: MutationCtx,
  taskId: Id<'chatroom_tasks'>,
  existing: Doc<'chatroom_taskDeliveryFailures'> | null,
  reason: TaskDeliveryFailure['reason']
): Promise<void> {
  if (!existing) {
    await ctx.db.insert('chatroom_taskDeliveryFailures', { taskId, reason });
  } else if (existing.reason !== reason) {
    await ctx.db.patch('chatroom_taskDeliveryFailures', existing._id, { reason });
  }
}

/**
 * Deletes a projection row the caller has already read in this mutation. The real-clear path
 * holds the row from its own check, so it deletes it directly rather than re-reading it.
 */
export function removeTaskDeliveryFailure(
  ctx: MutationCtx,
  row: Doc<'chatroom_taskDeliveryFailures'>
): Promise<void> {
  return ctx.db.delete('chatroom_taskDeliveryFailures', row._id);
}

/**
 * Makes the projection equal `failure` — the task's current `deliveryFailure`, or undefined
 * when the task has none. Idempotent: inserts, patches the reason, deletes, or writes nothing
 * when already equal.
 */
export async function syncTaskDeliveryFailure(
  ctx: MutationCtx,
  taskId: Id<'chatroom_tasks'>,
  failure: Pick<TaskDeliveryFailure, 'reason'> | undefined
): Promise<void> {
  const existing = await readTaskDeliveryFailure(ctx, taskId);
  if (failure) {
    await upsertProjectionRow(ctx, taskId, existing, failure.reason);
  } else if (existing) {
    await removeTaskDeliveryFailure(ctx, existing);
  }
}
