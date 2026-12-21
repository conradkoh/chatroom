/**
 * Task-status reconciliation policy for the daemon task service.
 *
 * One authoritative status-feed emission tells the service which tasks are
 * active, what their revision is, and which tasks left the feed. This module
 * holds the pure decisions: role feed grouping, adopted and departed tasks,
 * tracked backend status revisions, read-token pruning, and watch coverage.
 */
import { isDeliverableTaskStatus, type AssignedTask } from '../entities/assigned-task.js';
import {
  shouldPruneTaskReadIntentToken,
  type BackendTaskStatusView,
  type StartableBackendStatus,
} from './evaluate-task-read-discrepancies.js';
import {
  diffRoleTaskFeed,
  groupRoleTaskFeed,
  type RoleTaskFeedChange,
  type RoleTaskFeedGroups,
} from './role-task-feed.js';
import { redeliveryKey } from './task-redelivery-policy.js';

/** Status and revision of one task row, compared to decide a staged snapshot eviction. */
export interface TaskSnapshotRevision {
  readonly status: AssignedTask['status'];
  readonly updatedAt: number;
}

/** True when a staged snapshot no longer matches the authoritative feed revision. */
export function shouldEvictStagedSnapshot(
  staged: TaskSnapshotRevision,
  incoming: TaskSnapshotRevision
): boolean {
  return staged.status !== incoming.status || staged.updatedAt !== incoming.updatedAt;
}

/**
 * Tracked backend status for a backend-confirmed transition, or null when the
 * status is not an active status the daemon tracks.
 */
export function trackedBackendStatusFor(
  status: string,
  updatedAt: number
): BackendTaskStatusView | null {
  if (status === 'pending' || status === 'acknowledged' || status === 'in_progress') {
    return { status, updatedAt };
  }
  return null;
}

export type TaskStatusTrackingAction =
  | { readonly action: 'skip' }
  | {
      readonly action: 'track-startable';
      readonly status: StartableBackendStatus;
      readonly updatedAt: number;
    }
  | { readonly action: 'track-in-progress'; readonly updatedAt: number }
  | { readonly action: 'forget' };

/**
 * Tracks one feed task row. An older revision never replaces or erases the
 * tracked view. A startable status also moves the read-token revision; an
 * in-progress or non-active status ends the work-evidence episode.
 */
export function planTaskStatusTracking(args: {
  tracked: BackendTaskStatusView | undefined;
  status: AssignedTask['status'];
  updatedAt: number;
}): TaskStatusTrackingAction {
  if (args.tracked !== undefined && args.updatedAt < args.tracked.updatedAt) {
    return { action: 'skip' };
  }
  if (args.status === 'pending' || args.status === 'acknowledged') {
    return { action: 'track-startable', status: args.status, updatedAt: args.updatedAt };
  }
  if (args.status === 'in_progress') {
    return { action: 'track-in-progress', updatedAt: args.updatedAt };
  }
  return { action: 'forget' };
}

/** Which reconciliation timers cover one feed task. */
export interface TaskWatchDecision {
  readonly task: AssignedTask;
  readonly watchPending: boolean;
  readonly watchInProgress: boolean;
}

export interface ReconcileTaskStatusesPlan {
  readonly nextGroups: RoleTaskFeedGroups;
  readonly changedGroups: readonly RoleTaskFeedChange[];
  /** Feed tasks with no local entry: each starts a fresh redelivery cycle. */
  readonly adoptedTasks: readonly AssignedTask[];
  /** Local tasks absent from the feed: each needs end-of-task cleanup. */
  readonly departedTasks: readonly AssignedTask[];
  /** Tracked backend status view after the feed is applied. */
  readonly nextBackendStatuses: ReadonlyMap<string, BackendTaskStatusView>;
  /** Keys whose work evidence and read token must be cleared. */
  readonly clearedEvidenceTokenKeys: readonly string[];
  /** Keys whose read token must be pruned because the revision changed. */
  readonly prunedReadTokenKeys: readonly string[];
  readonly watchDecisions: readonly TaskWatchDecision[];
}

/**
 * Plans one status-feed reconciliation from the previous local entries, the
 * tracked revision maps, and the incoming feed rows.
 */
export function planReconcileTaskStatuses(args: {
  feedGroups: RoleTaskFeedGroups;
  previousTasks: readonly AssignedTask[];
  tasks: readonly AssignedTask[];
  trackedBackendStatuses: ReadonlyMap<string, BackendTaskStatusView>;
  readIntentTokens: ReadonlyMap<string, string>;
  workEvidenceKeys: Iterable<string>;
}): ReconcileTaskStatusesPlan {
  const nextGroups = groupRoleTaskFeed(args.tasks);
  const changedGroups = diffRoleTaskFeed(args.feedGroups, nextGroups);

  const previousByKey = new Map<string, AssignedTask>();
  for (const task of args.previousTasks) {
    previousByKey.set(redeliveryKey(task.chatroomId, task.agentConfig.role, task.taskId), task);
  }

  const snapshotKeys = new Set<string>();
  const adoptedTasks: AssignedTask[] = [];
  for (const task of args.tasks) {
    const key = redeliveryKey(task.chatroomId, task.agentConfig.role, task.taskId);
    snapshotKeys.add(key);
    if (!previousByKey.has(key)) adoptedTasks.push(task);
  }

  const departedTasks: AssignedTask[] = [];
  for (const [key, task] of previousByKey) {
    if (!snapshotKeys.has(key)) departedTasks.push(task);
  }

  const clearedEvidenceTokenKeys: string[] = [];
  const clearedKeys = new Set<string>();
  const clearEvidenceToken = (key: string): void => {
    if (clearedKeys.has(key)) return;
    clearedKeys.add(key);
    clearedEvidenceTokenKeys.push(key);
  };

  const trackedKeys = new Set<string>([
    ...args.trackedBackendStatuses.keys(),
    ...args.workEvidenceKeys,
    ...args.readIntentTokens.keys(),
  ]);
  const nextBackendStatuses = new Map(args.trackedBackendStatuses);
  for (const key of trackedKeys) {
    if (snapshotKeys.has(key)) continue;
    nextBackendStatuses.delete(key);
    clearEvidenceToken(key);
  }

  const prunedReadTokenKeys: string[] = [];
  for (const task of args.tasks) {
    const key = redeliveryKey(task.chatroomId, task.agentConfig.role, task.taskId);
    const action = planTaskStatusTracking({
      tracked: nextBackendStatuses.get(key),
      status: task.status,
      updatedAt: task.updatedAt,
    });
    if (action.action === 'skip') continue;
    if (action.action === 'track-startable') {
      nextBackendStatuses.set(key, { status: action.status, updatedAt: action.updatedAt });
      if (
        shouldPruneTaskReadIntentToken(
          args.readIntentTokens.get(key),
          action.status,
          action.updatedAt
        )
      ) {
        prunedReadTokenKeys.push(key);
      }
      continue;
    }
    if (action.action === 'track-in-progress') {
      nextBackendStatuses.set(key, { status: 'in_progress', updatedAt: action.updatedAt });
      clearEvidenceToken(key);
      continue;
    }
    nextBackendStatuses.delete(key);
    clearEvidenceToken(key);
  }

  return {
    nextGroups,
    changedGroups,
    adoptedTasks,
    departedTasks,
    nextBackendStatuses,
    clearedEvidenceTokenKeys,
    prunedReadTokenKeys,
    watchDecisions: args.tasks.map((task) => ({
      task,
      watchPending: isDeliverableTaskStatus(task.status),
      watchInProgress: task.status === 'in_progress',
    })),
  };
}
