/**
 * transitionTask usecase
 *
 * This module is the public API for transitioning task state.
 * It wraps the underlying FSM transition, emits the task-change and status
 * signals, and releases ephemeral agent capacity after terminal transitions.
 *
 * ## Design
 *
 * The usecase exposes the same function signature as the FSM layer so
 * all existing callers remain unchanged. Internally it:
 *
 *   1. Delegates the FSM transition to `lib/taskStateMachine.transitionTask`
 *   2. After terminal transitions, releases ephemeral agent capacity
 *
 * Queue promotion is daemon-owned for placed rooms: the daemon projects its
 * local terminal transition and requests promotion when the room shows no
 * active task. An unplaced (custom) room has no daemon, so this usecase runs
 * the guarded unplaced-room helper after terminal transitions.
 *
 * ## Callers
 *
 * All callers should import from this module:
 *   import { transitionTask } from '../src/domain/usecase/task/transition-task'
 *
 * The FSM rules, type definitions, and helper functions remain in
 * lib/taskStateMachine.ts as the authoritative implementation.
 *
 * Note: Agent restart for active tasks is now handled by the daemon's task monitor
 * instead of a backend ensure-agent handler.
 */

import { autoPromoteUnplacedRoom } from './promote-unplaced-room';
import { adjustTaskCountsForTransition } from './task-counts';
import { writeMachineTaskChange } from './write-machine-task-change';
import { writeTaskStatusSignals } from './write-task-status-signals';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import type { Task, TaskStatus } from '../../../../convex/lib/taskStateMachine';
import { transitionTask as fsmTransitionTask } from '../../../../convex/lib/taskStateMachine';
import { WorkspaceTaskInboxEventType } from '../../entities/chatroom-workspace-task-inbox';
import { TERMINAL_TASK_STATUSES } from '../../entities/task';
import type { TaskTransitionSource } from '../../entities/task-status-signal';
import { requestEphemeralAgentRelease } from '../agent/request-ephemeral-agent-release';
import { recordDoneEventOnQueueEmpty, type QueueEmptyCause } from '../chatroom/unread-status';
import { writeWorkspaceTaskInboxEvent } from '../machine/write-workspace-task-inbox-event';

// ============================================================================
// TYPES
// ============================================================================

/**
 * Narrow typed marker for the origin of a task transition signal.
 * Canonical definition lives in `task-status-signal`; re-exported
 * here so transition callers need only one import path. Currently only the
 * turn-failure recovery path sets this; all other callers omit it. It is
 * audit/diagnostic metadata and must never be used to suppress propagation.
 */
export type { TaskTransitionSource };

/**
 * Options for controlling side effects during a task transition.
 */
export interface TransitionTaskOptions {
  /**
   * When true, skips the participant status update
   * and skips updating the participant's lastStatus via transitionAgentStatus.
   *
   * Use this when the task is being externally force-completed (e.g. from the UI)
   * and the actual agent process may still be running. Emitting status events in
   * this case would mislead the UI — the agent will update its own status naturally
   * when it calls get-next-task again or when it crashes and exits.
   */
  skipAgentStatusUpdate?: boolean | undefined;

  /**
   * When true, skips automatic queue promotion after terminal transitions.
   * Ephemeral agent roles are still released on terminal transitions.
   *
   * Use this when the caller manages promotion explicitly or when the task
   * origin must not promote (for example an agent-origin custom completion).
   */
  skipAutoPromotion?: boolean | undefined;

  /**
   * Optional source marker written to both task-status signal projections.
   * Omitted callers keep existing behavior (no source field written).
   */
  source?: TaskTransitionSource | undefined;

  /**
   * When true, skips the workspace task-inbox `TaskUpdated` nudge. The FSM
   * transition and timeline/count signals still run. Used by a team switch so
   * rerouting a task cannot itself wake a daemon.
   */
  skipWorkspaceTaskInbox?: boolean | undefined;

  /**
   * Who caused a terminal transition that empties the work queue. `'user'` (the
   * default) resolves a pending handoff only. `'agent'` also records a done event
   * with no pending handoff. A daemon completion uses `applyTaskProjection`.
   */
  doneEventCause?: QueueEmptyCause | undefined;
}

// ============================================================================
// USECASE
// ============================================================================

/**
 * Transitions a task to a new status via the FSM, releases ephemeral agent
 * capacity after terminal transitions, and promotes queued work for unplaced
 * rooms. A placed room's promotion stays daemon-owned.
 *
 * Exposes the same signature as the underlying FSM function so all
 * callers can use this as a drop-in replacement.
 *
 * @param ctx - Convex mutation context
 * @param taskId - The task to transition
 * @param newStatus - The desired target status
 * @param trigger - FSM trigger label (must match a valid transition rule)
 * @param overrides - Optional field overrides applied after transition
 * @param options - Optional behavior flags (e.g. skipAgentStatusUpdate)
 */
export async function transitionTask(
  ctx: MutationCtx,
  taskId: Id<'chatroom_tasks'>,
  newStatus: TaskStatus,
  trigger: string,
  overrides?: Partial<Task>,
  options?: TransitionTaskOptions
): Promise<void> {
  // 0. Read old status before transition for counter adjustment
  const taskBeforeTransition = await ctx.db.get('chatroom_tasks', taskId);
  const oldStatus = taskBeforeTransition?.status;

  // 1. Delegate the FSM transition (validates rules, applies patches, logs)
  await fsmTransitionTask(ctx, taskId, newStatus, trigger, overrides);

  // 1a. Write timeline task-status signal for live cursor subscription
  const transitionedTask = await ctx.db.get('chatroom_tasks', taskId);
  if (transitionedTask) {
    if (!options?.skipWorkspaceTaskInbox) {
      await writeWorkspaceTaskInboxEvent(
        ctx,
        WorkspaceTaskInboxEventType.TaskUpdated,
        transitionedTask
      );
    }
    await writeTaskStatusSignals(ctx, transitionedTask, {
      source: options?.source,
    });
    // The change stream mirrors every task transition.
    await writeMachineTaskChange(ctx, {
      previous: taskBeforeTransition,
      next: transitionedTask,
      origin: 'legacy_transition',
    });
  }

  // 1b. Update materialized task counts
  if (taskBeforeTransition && oldStatus) {
    await adjustTaskCountsForTransition(ctx, taskBeforeTransition.chatroomId, oldStatus, newStatus);
  }

  // Task row and timeline signals above are authoritative; no audit duplicate is written.

  // 3. After terminal transitions, release ephemeral agent capacity and
  //    promote queued work in an unplaced room. A placed room returns
  //    `daemon_owned`, so its daemon keeps the promotion decision.
  if (TERMINAL_TASK_STATUSES.has(newStatus)) {
    const task = await ctx.db.get('chatroom_tasks', taskId);
    if (task) {
      await requestEphemeralAgentRelease(ctx, task);
      if (!options?.skipAutoPromotion) {
        await autoPromoteUnplacedRoom(ctx, task.chatroomId);
      }
      await recordDoneEventOnQueueEmpty(ctx, task.chatroomId, options?.doneEventCause ?? 'user');
    }
  }

  // Note: Agent restart for active tasks is now handled by the daemon's task monitor.
  // No backend scheduling needed here.
}

// Re-export the TaskStatus type so callers only need one import path
export type { TaskStatus } from '../../../../convex/lib/taskStateMachine';
