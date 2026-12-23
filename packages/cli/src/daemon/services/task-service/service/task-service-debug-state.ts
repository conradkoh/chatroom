/**
 * Daemon-local task state for `chatroom debug`.
 *
 * This is the in-memory read model that native delivery actually reads, so it
 * answers one question no server-side query can: does *this daemon* know about
 * the task? A task missing here can never be delivered, however healthy the
 * server's rows look, because nothing rehydrates this model from storage.
 *
 * Server-side models (`chatroom_tasks`, `chatroom_taskDeliveryReceipts`, …) come
 * from `api.daemon.chatroom.debug` and are reported separately, keyed by table
 * name.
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
  readonly workEvidence: number;
  readonly feedRoleSignatures: number;
  readonly pendingTaskReconciliationTimers: number;
  readonly stagedSnapshots: number;
}

/** Outcome counts of the last authoritative snapshot reconcile pass. */
export interface TaskMirrorReconcilePassSummary {
  readonly added: number;
  readonly updated: number;
  readonly removed: number;
  /** Removals skipped because the stream epoch changed while the snapshot was in flight. */
  readonly removalsSkippedByEpoch: number;
}

/** Health of the daemon task-mirror snapshot reconcile safety net. */
export interface TaskMirrorReconcileDebugState {
  readonly attemptCount: number;
  readonly successCount: number;
  readonly failureCount: number;
  readonly inFlight: boolean;
  readonly lastAttemptAt: number | null;
  readonly lastSuccessAt: number | null;
  /** Most recent failure message, truncated to a bounded non-sensitive string. */
  readonly lastError: string | null;
  readonly lastPass: TaskMirrorReconcilePassSummary | null;
}

const EMPTY_TASK_MIRROR_RECONCILE_DEBUG_STATE: TaskMirrorReconcileDebugState = {
  attemptCount: 0,
  successCount: 0,
  failureCount: 0,
  inFlight: false,
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastError: null,
  lastPass: null,
};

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
  /** Snapshot reconcile safety-net health and the last pass outcome. */
  readonly mirrorReconcile: TaskMirrorReconcileDebugState;
}

/** Pure projection of an already-loaded read model. */
export function buildTaskServiceDebugState(input: {
  taskInboxState: TaskInboxStateReader;
  chatroomId: string;
  snapshotStats?: TaskDeliverySnapshotStats | undefined;
  roleScopedCounts?: Readonly<Record<string, TaskServiceRoleStateCounts>> | undefined;
  mirrorReconcile?: TaskMirrorReconcileDebugState | undefined;
}): TaskServiceDebugState {
  const allTasks = input.taskInboxState.listAll();
  return {
    tasks: allTasks.filter((task) => task.chatroomId === input.chatroomId),
    knownTaskCount: allTasks.length,
    ...(input.snapshotStats !== undefined ? { deliverySnapshots: input.snapshotStats } : {}),
    roleScopedCounts: input.roleScopedCounts ?? {},
    mirrorReconcile: input.mirrorReconcile ?? EMPTY_TASK_MIRROR_RECONCILE_DEBUG_STATE,
  };
}
