/**
 * Task-inbox recovery policy for the daemon task service.
 *
 * Bootstrap recovery retries the automatic in-flight recovery on a backoff
 * ladder. In-flight recovery selects the tasks this daemon may release and
 * records a skip predicate for every task it leaves alone. This module holds
 * the pure decisions: the ladder delay, the scheduling guards, and the skip
 * predicates.
 */
import type { AssignedTask } from '../entities/assigned-task.js';
import { computeBackoffDelay, type BackoffOptions } from './compute-backoff-delay.js';

/** Deterministic bootstrap-recovery ladder: 1s doubling to a 30s cap. */
export const BOOTSTRAP_RECOVERY_BACKOFF: BackoffOptions = {
  baseMs: 1_000,
  maxMs: 30_000,
  jitter: 0,
};

/** Delay before one bootstrap recovery attempt; `attempt` is 1-based. */
export function bootstrapRecoveryDelay(attempt: number): number {
  return computeBackoffDelay(attempt, BOOTSTRAP_RECOVERY_BACKOFF);
}

/** True when the service can schedule a new bootstrap recovery timer. */
export function shouldScheduleBootstrapRecovery(state: {
  stopped: boolean;
  timerScheduled: boolean;
  pending: boolean;
}): boolean {
  return !state.stopped && !state.timerScheduled && state.pending;
}

/** True when the service can start a bootstrap recovery run. */
export function shouldRunBootstrapRecovery(state: { stopped: boolean; pending: boolean }): boolean {
  return !state.stopped && state.pending;
}

export type RecoverySkipPredicate =
  | 'machine_mismatch'
  | 'chatroom_mismatch'
  | 'role_mismatch'
  | 'assignee_mismatch'
  | 'redelivery_exhausted'
  | 'turn_failure_release_pending'
  | 'handoff_covered'
  | 'release_refused'
  | `status=${AssignedTask['status']}`;

/**
 * First mismatch between one feed task and the recovery scope, or undefined
 * when the task is in scope. `selectedRole` is lowercased.
 */
export function selectRecoverySkipPredicate(args: {
  task: AssignedTask;
  machineId: string;
  chatroomId?: string | undefined;
  selectedRole?: string | undefined;
}): RecoverySkipPredicate | undefined {
  const normalizedTaskRole = args.task.agentConfig.role.toLowerCase();
  if (args.task.agentConfig.machineId !== args.machineId) return 'machine_mismatch';
  if (args.task.status !== 'acknowledged' && args.task.status !== 'in_progress') {
    return `status=${args.task.status}`;
  }
  if (args.chatroomId !== undefined && args.task.chatroomId !== args.chatroomId) {
    return 'chatroom_mismatch';
  }
  if (args.selectedRole !== undefined && normalizedTaskRole !== args.selectedRole) {
    return 'role_mismatch';
  }
  if (args.task.assignedTo?.toLowerCase() !== normalizedTaskRole) return 'assignee_mismatch';
  return undefined;
}

/**
 * Automatic recovery also skips parked (uncovered-turn) tasks and
 * provider-failure backoff releases waiting in the work manager. Manual
 * (explicit) recovery bypasses both.
 */
export function selectAutomaticRecoverySkipPredicate(args: {
  alreadyParked: boolean;
  pendingTurnFailureRelease: boolean;
}): 'redelivery_exhausted' | 'turn_failure_release_pending' | undefined {
  if (args.alreadyParked) return 'redelivery_exhausted';
  if (args.pendingTurnFailureRelease) return 'turn_failure_release_pending';
  return undefined;
}

/** True when the latest handoff for the role covers this task. */
export function isTaskCoveredByHandoff(
  handoff: { readonly taskIds: readonly string[] } | null,
  taskId: string
): boolean {
  return handoff?.taskIds.includes(taskId) ?? false;
}
