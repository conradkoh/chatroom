/**
 * Turn-failure backoff policy for the agent work manager.
 *
 * The work manager keeps the timers and the per-role retry state. This module
 * holds the pure decisions: key shapes, the delay for each retry ladder, and
 * when a backoff release must be skipped.
 */
import { computeBackoffDelay, REDELIVERY_BACKOFF_OPTIONS } from './compute-backoff-delay.js';
import type { TaskStatus } from '../entities/assigned-task.js';

/** Upper bound for the wait between respawn start retries. Retries are unbounded; the interval is capped here. */
const RESPAWN_RETRY_MAX_INTERVAL_MS = 10 * 60_000;
const RESPAWN_RETRY_BASE_MS = 1_000;

/** Deterministic retry ladder for daemon-owned role recovery. */
const RECOVERY_RETRY_BACKOFF = { baseMs: 1_000, maxMs: 30_000, jitter: 0 } as const;

/** Deterministic retry ladder for the offline-agent watcher: 1s base, 15s cap. */
const OFFLINE_RESTART_RETRY_BACKOFF = { baseMs: 1_000, maxMs: 15_000, jitter: 0 } as const;

/** Deterministic retry ladder for a failed respawn start: 1s base, 10-minute cap. */
const RESPAWN_RETRY_BACKOFF = {
  baseMs: RESPAWN_RETRY_BASE_MS,
  maxMs: RESPAWN_RETRY_MAX_INTERVAL_MS,
  jitter: 0,
} as const;

/** Identifies a provider-failure release that is waiting out its backoff delay. */
export interface TurnFailureReleaseKey {
  readonly chatroomId: string;
  readonly role: string;
  readonly taskId: string;
}

/** Stable key for one task's pending turn-failure release; role case is ignored. */
export function turnFailureReleaseKey({ chatroomId, role, taskId }: TurnFailureReleaseKey): string {
  return `${chatroomId}:${role.toLowerCase()}:${taskId}`;
}

/** Key prefix that selects every pending turn-failure release for one chatroom and role. */
export function turnFailureReleasePrefix(chatroomId: string, role: string): string {
  return `${chatroomId}:${role.toLowerCase()}:`;
}

/** Delay before a provider-failure release, from the attempt count. */
export function turnFailureReleaseDelay(attempt: number): number {
  return computeBackoffDelay(attempt, REDELIVERY_BACKOFF_OPTIONS);
}

/** Delay before the next role-recovery retry, from the attempt count. */
export function recoveryRetryDelay(attempt: number): number {
  return computeBackoffDelay(attempt, RECOVERY_RETRY_BACKOFF);
}

/** Delay before the next respawn start retry, from the attempt count. */
export function respawnRetryDelay(attempt: number): number {
  return computeBackoffDelay(attempt, RESPAWN_RETRY_BACKOFF);
}

/** Delay before the next offline-agent restart attempt, from the attempt count. */
export function offlineRestartRetryDelay(attempt: number): number {
  return computeBackoffDelay(attempt, OFFLINE_RESTART_RETRY_BACKOFF);
}

/** Why a backoff release is skipped, or undefined when the release may run. */
export type TurnFailureReleaseSkipReason = 'task_not_current' | 'task_active';

/**
 * Decide whether a backoff release may run. The release runs only while the task
 * is one of the role's in-progress inbox entries and is not the active task.
 */
export function turnFailureReleaseSkipReason(args: {
  readonly inboxStatus: TaskStatus | undefined;
  readonly activeTaskId: string | undefined;
  readonly taskId: string;
}): TurnFailureReleaseSkipReason | undefined {
  if (args.inboxStatus !== 'in_progress') return 'task_not_current';
  if (args.activeTaskId === args.taskId) return 'task_active';
  return undefined;
}
