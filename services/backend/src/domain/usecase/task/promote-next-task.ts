/**
 * promote-next-task usecase
 *
 * Promotes the oldest queued message (from chatroom_messageQueue) to an active task.
 * This usecase is the single source of truth for queue promotion logic.
 *
 * ## Design
 *
 * The function accepts explicit dependency interfaces rather than a Convex
 * context directly, making it pure and trivially unit-testable.
 *
 * The caller is responsible for wiring real implementations from `ctx`.
 * Use `makePromoteNextTaskDeps(ctx)` from `convex/lib/promoteNextTaskDeps.ts`
 * to create the standard wiring.
 *
 * The shared usecase guards the room: it promotes only when the room holds no
 * active task. Convex holds the room-wide active-task record, so the guard
 * lives here for every caller, including the daemon ingress mutation.
 */

import type { Id } from '../../../../convex/_generated/dataModel';

// ============================================================================
// DEPENDENCY INTERFACES
// ============================================================================

/**
 * Queue record shape required by promote-next-task.
 */
export interface QueuedMessage {
  _id: Id<'chatroom_messageQueue'>;
  queuePosition: number;
}

/**
 * Explicit dependencies for promoteNextTask.
 * Inject real implementations from ctx in mutations.
 * Inject mocks in tests.
 *
 * Use `makePromoteNextTaskDeps(ctx)` for the standard wiring.
 */
export interface PromoteNextTaskDeps {
  /**
   * Returns false when the room holds an active task. The usecase then returns
   * `active_task_exists` before it reads the queue.
   */
  canPromote: (chatroomId: Id<'chatroom_rooms'>) => Promise<boolean>;

  /**
   * Returns the oldest queued message record for a chatroom.
   * Returns null if none exist.
   */
  getOldestQueuedMessage: (chatroomId: Id<'chatroom_rooms'>) => Promise<QueuedMessage | null>;

  /**
   * Promotes a queue record: creates message + task, deletes queue record.
   * Returns { taskId } on success.
   */
  promoteQueuedMessage: (
    queuedMessageId: Id<'chatroom_messageQueue'>
  ) => Promise<{ taskId: Id<'chatroom_tasks'> } | null>;
}

// ============================================================================
// RESULT TYPE
// ============================================================================

export type PromoteNextTaskResult =
  | { promoted: Id<'chatroom_tasks'>; reason: 'success' }
  | { promoted: null; reason: 'active_task_exists' | 'no_queued_tasks' };

// ============================================================================
// USECASE
// ============================================================================

/**
 * Promotes the oldest queued message to a pending task.
 *
 * Pure function — all side effects are injected via `deps`.
 *
 * @param chatroomId - The chatroom to promote within.
 * @param deps - Injected dependencies.
 * @returns The result of the promotion attempt.
 */
export async function promoteNextTask(
  chatroomId: Id<'chatroom_rooms'>,
  deps: PromoteNextTaskDeps
): Promise<PromoteNextTaskResult> {
  // 0. Guard: the room must hold no active task.
  if (!(await deps.canPromote(chatroomId))) {
    return { promoted: null, reason: 'active_task_exists' };
  }

  // 1. Find the oldest queued message (lowest queuePosition first).
  const nextMessage = await deps.getOldestQueuedMessage(chatroomId);
  if (!nextMessage) {
    return { promoted: null, reason: 'no_queued_tasks' };
  }

  // 2. Promote: queue record → message + task.
  const result = await deps.promoteQueuedMessage(nextMessage._id);
  if (!result) {
    return { promoted: null, reason: 'no_queued_tasks' };
  }

  return { promoted: result.taskId, reason: 'success' };
}
