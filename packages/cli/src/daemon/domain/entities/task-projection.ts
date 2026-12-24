/**
 * Daemon → Convex task status projection fact.
 *
 * The daemon owns the status of every task it is placed for. It publishes one
 * fact per status change through the durable projection outbox. The order is
 * the outbox position `(journalId, sequence)`: Convex applies a fact only when
 * it is the next position in its journal or a new generation.
 */

/** Task statuses a projection fact can carry; mirrors the backend wire tuple. */
export const TASK_PROJECTION_STATUSES = [
  'pending',
  'acknowledged',
  'in_progress',
  'completed',
] as const;

export type TaskProjectionStatus = (typeof TASK_PROJECTION_STATUSES)[number];

/** Durable outbox position: `journalId` names the queue, `sequence` is its row id. */
export interface TaskProjectionOrder {
  readonly journalId: string;
  readonly sequence: number;
}

/** One task status projection fact, carrying the full change it records. */
export interface TaskProjectionFact {
  readonly machineId: string;
  readonly taskId: string;
  readonly status: TaskProjectionStatus;
  readonly occurredAt: number;
  readonly order: TaskProjectionOrder;
  readonly assignedTo?: string | undefined;
  readonly acknowledgedAt?: number | undefined;
  readonly startedAt?: number | undefined;
  readonly completedAt?: number | undefined;
}

/** Results the backend reports for one applied fact. All outcomes are terminal. */
export const TASK_PROJECTION_APPLY_RESULTS = [
  'applied',
  'duplicate',
  'stale',
  'task_missing',
  'rejected',
] as const;

export type TaskProjectionApplyResult = (typeof TASK_PROJECTION_APPLY_RESULTS)[number];

/** States a recorded daemon task-status sync failure can hold; mirrors the backend wire tuple. */
export const TASK_SYNC_FAILURE_STATES = ['retrying', 'failed'] as const;

export type TaskSyncFailureState = (typeof TASK_SYNC_FAILURE_STATES)[number];

/** Writable failure reasons; mirrors the backend wire tuple. `task_missing` log only. */
export const TASK_SYNC_FAILURE_REASONS = [
  'send_error',
  'backend_rejected',
  'superseded',
  'invalid_fact',
] as const;

export type TaskSyncFailureReason = (typeof TASK_SYNC_FAILURE_REASONS)[number];

/** One sync-failure report from the publisher to the task service. */
export interface TaskSyncFailureReport {
  readonly taskId: string;
  readonly order: TaskProjectionOrder;
  readonly daemonStatus: TaskProjectionStatus;
  readonly state: TaskSyncFailureState;
  readonly reason: TaskSyncFailureReason;
  readonly error: string;
  readonly attempts: number;
  readonly firstFailureAt: number;
  readonly lastAttemptAt: number;
}
