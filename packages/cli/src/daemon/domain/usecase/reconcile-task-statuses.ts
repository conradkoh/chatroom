/**
 * Task-status reconciliation policy for the daemon task service.
 *
 * One authoritative status-feed emission tells the service which tasks are
 * active, what their revision is, and which tasks left the feed. This module
 * holds the pure decisions: role feed grouping, adopted and departed tasks,
 * work-evidence cleanup, and watch coverage.
 */
import {
  diffRoleTaskFeed,
  groupRoleTaskFeed,
  type RoleTaskFeedChange,
  type RoleTaskFeedGroups,
} from './role-task-feed.js';
import { redeliveryKey } from './task-redelivery-policy.js';
import {
  isDeliverableTaskStatus,
  type ActiveTaskStatus,
  type AssignedTask,
} from '../entities/assigned-task.js';

/** Status and revision of one task row, compared to decide a staged snapshot eviction. */
export interface TaskSnapshotRevision {
  readonly status: ActiveTaskStatus;
  readonly updatedAt: number;
}

/** True when a staged snapshot no longer matches the authoritative feed revision. */
export function shouldEvictStagedSnapshot(
  staged: TaskSnapshotRevision,
  incoming: TaskSnapshotRevision
): boolean {
  return staged.status !== incoming.status || staged.updatedAt !== incoming.updatedAt;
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
  /** Keys whose work evidence must be cleared: departed tasks and in_progress rows. */
  readonly clearedEvidenceKeys: readonly string[];
  readonly watchDecisions: readonly TaskWatchDecision[];
}

function previousTasksByKey(previousTasks: readonly AssignedTask[]): Map<string, AssignedTask> {
  const byKey = new Map<string, AssignedTask>();
  for (const task of previousTasks) {
    byKey.set(redeliveryKey(task.chatroomId, task.agentConfig.role, task.taskId), task);
  }
  return byKey;
}

function collectSnapshotKeys(
  tasks: readonly AssignedTask[],
  previousByKey: ReadonlyMap<string, AssignedTask>
): { snapshotKeys: ReadonlySet<string>; adoptedTasks: readonly AssignedTask[] } {
  const snapshotKeys = new Set<string>();
  const adoptedTasks: AssignedTask[] = [];
  for (const task of tasks) {
    const key = redeliveryKey(task.chatroomId, task.agentConfig.role, task.taskId);
    snapshotKeys.add(key);
    if (!previousByKey.has(key)) adoptedTasks.push(task);
  }
  return { snapshotKeys, adoptedTasks };
}

function findDepartedTasks(
  previousByKey: ReadonlyMap<string, AssignedTask>,
  snapshotKeys: ReadonlySet<string>
): AssignedTask[] {
  const departed: AssignedTask[] = [];
  for (const [key, task] of previousByKey) {
    if (!snapshotKeys.has(key)) departed.push(task);
  }
  return departed;
}

/**
 * Keys whose work-evidence episode ends: tasks that left the feed, and feed
 * tasks that arrived as in_progress. Ordered for a stable test comparison.
 */
function planClearedEvidenceKeys(args: {
  tasks: readonly AssignedTask[];
  workEvidenceKeys: Iterable<string>;
  snapshotKeys: ReadonlySet<string>;
}): string[] {
  const cleared = new Set<string>();
  for (const key of args.workEvidenceKeys) {
    if (!args.snapshotKeys.has(key)) cleared.add(key);
  }
  for (const task of args.tasks) {
    if (task.status !== 'in_progress') continue;
    cleared.add(redeliveryKey(task.chatroomId, task.agentConfig.role, task.taskId));
  }
  return [...cleared];
}

function planWatchDecisions(tasks: readonly AssignedTask[]): TaskWatchDecision[] {
  return tasks.map((task) => ({
    task,
    watchPending: isDeliverableTaskStatus(task.status),
    watchInProgress: task.status === 'in_progress',
  }));
}

/**
 * Plans one status-feed reconciliation from the previous local entries and the
 * incoming feed rows.
 */
export function planReconcileTaskStatuses(args: {
  feedGroups: RoleTaskFeedGroups;
  previousTasks: readonly AssignedTask[];
  tasks: readonly AssignedTask[];
  workEvidenceKeys: Iterable<string>;
}): ReconcileTaskStatusesPlan {
  const nextGroups = groupRoleTaskFeed(args.tasks);
  const changedGroups = diffRoleTaskFeed(args.feedGroups, nextGroups);
  const previousByKey = previousTasksByKey(args.previousTasks);
  const { snapshotKeys, adoptedTasks } = collectSnapshotKeys(args.tasks, previousByKey);
  return {
    nextGroups,
    changedGroups,
    adoptedTasks,
    departedTasks: findDepartedTasks(previousByKey, snapshotKeys),
    clearedEvidenceKeys: planClearedEvidenceKeys({
      tasks: args.tasks,
      workEvidenceKeys: args.workEvidenceKeys,
      snapshotKeys,
    }),
    watchDecisions: planWatchDecisions(args.tasks),
  };
}
