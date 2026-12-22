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
import { v } from 'convex/values';

import { toLiteralValidators } from './_shared/v-literals-of';
import type { Id } from '../../../convex/_generated/dataModel';

/** Task statuses a daemon projection can write. */
const TASK_PROJECTION_STATUSES = ['pending', 'acknowledged', 'in_progress', 'completed'] as const;

export type TaskProjectionStatus = (typeof TASK_PROJECTION_STATUSES)[number];

export const taskProjectionStatusValidator = v.union(
  ...toLiteralValidators(TASK_PROJECTION_STATUSES)
);

/** Durable daemon outbox position: `journalId` names the queue, `sequence` is its row id. */
export const taskProjectionOrderValidator = v.object({
  journalId: v.string(),
  sequence: v.number(),
});

export interface TaskProjectionOrder {
  readonly journalId: string;
  readonly sequence: number;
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

export interface TaskProjectionFact {
  readonly machineId: string;
  readonly taskId: Id<'chatroom_tasks'>;
  readonly status: TaskProjectionStatus;
  readonly occurredAt: number;
  readonly order: TaskProjectionOrder;
  readonly assignedTo?: string | undefined;
  readonly acknowledgedAt?: number | undefined;
  readonly startedAt?: number | undefined;
  readonly completedAt?: number | undefined;
}

/**
 * Outcome of applying one projection fact. Every outcome except a transient
 * error is terminal for the daemon outbox: `applied`, `duplicate` and `stale`
 * mean the fact is accounted for; `task_missing` and `rejected` mean the fact
 * can never apply.
 */
export type TaskProjectionApplyResult =
  'applied' | 'duplicate' | 'stale' | 'task_missing' | 'rejected';
