/**
 * Daemon → Convex task status projection fact.
 *
 * The daemon owns the status of every task it is placed for. It publishes one
 * fact per status change through the durable projection outbox. The order is
 * the outbox position `(journalId, sequence)`: Convex applies a fact only when
 * it is the next position in its journal or a new generation.
 */

/** Task statuses a projection fact can carry. */
export type TaskProjectionStatus = 'pending' | 'acknowledged' | 'in_progress' | 'completed';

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

/** Result the backend reports for one applied fact. All outcomes are terminal. */
export type TaskProjectionApplyResult =
  'applied' | 'duplicate' | 'stale' | 'task_missing' | 'rejected';
