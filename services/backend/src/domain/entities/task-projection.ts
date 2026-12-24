/**
 * Daemon → Convex task status projection fact.
 *
 * The daemon that owns a task decides its status and publishes one fact per
 * status change. Convex writes `chatroom_tasks` and its projections from that
 * fact. The monotonic order is the daemon's durable outbox position
 * `(journalId, sequence)`: a repeated position is a duplicate, a lower
 * sequence in the same journal is stale, and a new journal is a new
 * generation.
 */
import { v, type Infer } from 'convex/values';

import { toLiteralValidators } from './_shared/v-literals-of';

/** Task statuses a daemon projection can write. */
// fallow-ignore-next-line unused-export
export const TASK_PROJECTION_STATUSES = [
  'pending',
  'acknowledged',
  'in_progress',
  'completed',
] as const;

export type TaskProjectionStatus = (typeof TASK_PROJECTION_STATUSES)[number];

export const taskProjectionStatusValidator = v.union(
  ...toLiteralValidators(TASK_PROJECTION_STATUSES)
);

/** States a recorded daemon task-status sync failure can hold. */
// fallow-ignore-next-line unused-export
export const TASK_SYNC_FAILURE_STATES = ['retrying', 'failed'] as const;
// fallow-ignore-next-line unused-type
export type TaskSyncFailureState = (typeof TASK_SYNC_FAILURE_STATES)[number];

/** Writable reasons. `task_missing` stays a daemon log only (PRD D5). */
// fallow-ignore-next-line unused-export
export const TASK_SYNC_FAILURE_REASONS = [
  'send_error',
  'backend_rejected',
  'superseded',
  'invalid_fact',
] as const;
export type TaskSyncFailureReason = (typeof TASK_SYNC_FAILURE_REASONS)[number];

/** Fixed maximum length of the stored user-safe error summary. */
export const TASK_SYNC_FAILURE_ERROR_MAX_LENGTH = 500;

const taskSyncFailureStateValidator = v.union(...toLiteralValidators(TASK_SYNC_FAILURE_STATES));
export const taskSyncFailureReasonValidator = v.union(
  ...toLiteralValidators(TASK_SYNC_FAILURE_REASONS)
);
export const taskSyncFailureValidator = v.object({
  state: taskSyncFailureStateValidator,
  reason: taskSyncFailureReasonValidator,
  error: v.string(),
  attempts: v.number(),
  firstFailureAt: v.number(),
  lastAttemptAt: v.number(),
});
export type TaskSyncFailure = Infer<typeof taskSyncFailureValidator>;

/** Durable daemon outbox position: `journalId` names the queue, `sequence` is its row id. */
export const taskProjectionOrderValidator = v.object({
  journalId: v.string(),
  sequence: v.number(),
});

export type TaskProjectionOrder = Infer<typeof taskProjectionOrderValidator>;

/** True for a non-negative integer outbox sequence. */
export function isValidTaskProjectionOrder(order: TaskProjectionOrder): boolean {
  return Number.isInteger(order.sequence) && order.sequence >= 0;
}

/** One daemon projection fact, carrying the full change it records. */
export const taskProjectionFactValidator = v.object({
  machineId: v.string(),
  taskId: v.id('chatroom_tasks'),
  status: taskProjectionStatusValidator,
  occurredAt: v.number(),
  order: taskProjectionOrderValidator,
  assignedTo: v.optional(v.string()),
  acknowledgedAt: v.optional(v.number()),
  startedAt: v.optional(v.number()),
  completedAt: v.optional(v.number()),
});

/** One daemon projection fact, derived from its validator so the two cannot drift. */
export type TaskProjectionFact = Infer<typeof taskProjectionFactValidator>;

/** Every terminal outcome of applying one projection fact. */
// fallow-ignore-next-line unused-export
export const TASK_PROJECTION_APPLY_RESULTS = [
  'applied',
  'duplicate',
  'stale',
  'task_missing',
  'rejected',
] as const;

/**
 * Outcome of applying one projection fact. Every outcome except a transient
 * error is terminal for the daemon outbox: `applied`, `duplicate` and `stale`
 * mean the fact is accounted for; `task_missing` and `rejected` mean the fact
 * can never apply.
 */
export type TaskProjectionApplyResult = (typeof TASK_PROJECTION_APPLY_RESULTS)[number];
