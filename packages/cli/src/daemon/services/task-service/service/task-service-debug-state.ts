/**
 * Daemon-local task state for `chatroom debug`.
 *
 * This is the in-memory read model that native delivery actually reads, so it
 * answers one question no server-side query can: does *this daemon* know about
 * the task? A task missing here can never be delivered, however healthy the
 * server's rows look, because nothing rehydrates this model from storage.
 *
 * Server-side models (`chatroom_tasks`, `chatroomWorkspaceTaskInbox`,
 * `chatroom_taskDeliveryReceipts`, …) come from `api.daemon.chatroom.debug` and
 * are reported separately, keyed by table name.
 */

import type { TaskDeliverySnapshotStats } from './ports/task-delivery-snapshot.js';
import type { AssignedTask } from '../../../domain/entities/assigned-task.js';
import type { TaskInboxStateReader } from '../../../infrastructure/inbox/task-inbox-state.js';

export interface TaskServiceRoleStateCounts {
  readonly turnFailureCounts: number;
  readonly uncoveredLadder: number;
  readonly redeliveryExhaustedKeys: number;
  readonly retryWarnings: number;
  readonly warningProbed: number;
  readonly pendingTurnFailureReleases: number;
  readonly backendTaskStatuses: number;
  readonly workEvidence: number;
  readonly taskReadIntentTokens: number;
  readonly pendingEvents: number;
  readonly scheduledEventIds: number;
  readonly deliveredEventIds: number;
  readonly taskChains: number;
  readonly pendingTaskReconciliationTimers: number;
  readonly stagedSnapshots: number;
}

export interface TaskServiceDebugState {
  /** Tasks in the local read model for this chatroom — the only input delivery reads. */
  readonly tasks: readonly AssignedTask[];
  /**
   * Tasks the read model holds across every chatroom. Separates "inbox alive but
   * missing this task" from "inbox never received anything".
   */
  readonly knownTaskCount: number;
  /** In-memory delivery snapshot cache counters for fast-path rollout checks. */
  readonly deliverySnapshots?: TaskDeliverySnapshotStats | undefined;
  /** Per-role in-memory state counts for this chatroom. */
  readonly roleScopedCounts: Readonly<Record<string, TaskServiceRoleStateCounts>>;
  /** Active task-inbox retry watcher entries for diagnostics. */
  readonly retryWatchers: {
    readonly delivery: { readonly timers: number; readonly attempts: number };
    readonly acknowledgement: { readonly timers: number; readonly attempts: number };
  };
}

/** Pure projection of an already-loaded read model. */
export function buildTaskServiceDebugState(input: {
  taskInboxState: TaskInboxStateReader;
  chatroomId: string;
  snapshotStats?: TaskDeliverySnapshotStats | undefined;
  roleScopedCounts?: Readonly<Record<string, TaskServiceRoleStateCounts>> | undefined;
  retryWatchers?: TaskServiceDebugState['retryWatchers'] | undefined;
}): TaskServiceDebugState {
  const allTasks = input.taskInboxState.listAll();
  return {
    tasks: allTasks.filter((task) => task.chatroomId === input.chatroomId),
    knownTaskCount: allTasks.length,
    ...(input.snapshotStats !== undefined ? { deliverySnapshots: input.snapshotStats } : {}),
    roleScopedCounts: input.roleScopedCounts ?? {},
    retryWatchers: input.retryWatchers ?? {
      delivery: { timers: 0, attempts: 0 },
      acknowledgement: { timers: 0, attempts: 0 },
    },
  };
}
