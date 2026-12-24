/**
 * Task-inbox recovery policy for the daemon task service.
 *
 * Bootstrap recovery retries the automatic in-flight recovery on a backoff
 * ladder. In-flight recovery selects the tasks this daemon may release and
 * records a skip predicate for every task it leaves alone. This module holds
 * the pure decisions: the ladder delay, the scheduling guards, and the skip
 * predicates.
 */
import { computeBackoffDelay, type BackoffOptions } from './compute-backoff-delay.js';
import type { AssignedTask, TaskStatus } from '../entities/assigned-task.js';

/** Deterministic bootstrap-recovery ladder: 1s doubling to a 30s cap. */
const BOOTSTRAP_RECOVERY_BACKOFF: BackoffOptions = {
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

interface RecoveryScope {
  readonly machineId: string;
  readonly chatroomId?: string | undefined;
  readonly selectedRole?: string | undefined;
}

function isRecoverableStatus(status: TaskStatus): boolean {
  return status === 'acknowledged' || status === 'in_progress';
}

/** True when the optional scope value is absent or matches the task value. */
function scopeMatches(actual: string, expected: string | undefined): boolean {
  return expected === undefined || actual === expected;
}

function assigneeMatches(assignedTo: string | undefined, normalizedTaskRole: string): boolean {
  return assignedTo?.toLowerCase() === normalizedTaskRole;
}

function selectScopeSkipPredicate(
  task: AssignedTask,
  scope: RecoveryScope
): RecoverySkipPredicate | undefined {
  if (task.agentConfig.machineId !== scope.machineId) return 'machine_mismatch';
  if (!isRecoverableStatus(task.status)) return `status=${task.status}`;
  if (!scopeMatches(task.chatroomId, scope.chatroomId)) return 'chatroom_mismatch';
  return undefined;
}

function selectRoleSkipPredicate(
  task: AssignedTask,
  scope: RecoveryScope
): RecoverySkipPredicate | undefined {
  const normalizedTaskRole = task.agentConfig.role.toLowerCase();
  if (!scopeMatches(normalizedTaskRole, scope.selectedRole)) return 'role_mismatch';
  if (!assigneeMatches(task.assignedTo, normalizedTaskRole)) return 'assignee_mismatch';
  return undefined;
}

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
  return selectScopeSkipPredicate(args.task, args) ?? selectRoleSkipPredicate(args.task, args);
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
