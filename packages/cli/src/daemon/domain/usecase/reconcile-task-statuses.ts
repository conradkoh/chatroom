/**
 * Task-status reconciliation policy for the daemon task service.
 *
 * One authoritative status-feed emission tells the service which tasks are
 * active, what their revision is, and which tasks left the feed. This module
 * holds the pure decisions: role feed grouping, adopted and departed tasks,
 * tracked backend status revisions, read-token pruning, and watch coverage.
 */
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
import { isDeliverableTaskStatus, type AssignedTask } from '../entities/assigned-task.js';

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

interface TrackedRevision {
  readonly status: StartableBackendStatus;
  readonly updatedAt: number;
}

/** How one feed row changes the tracked status, the read token, and the work evidence. */
export interface TaskStatusTracking {
  /** Next tracked view; undefined when the task leaves the tracked statuses. */
  readonly view: BackendTaskStatusView | undefined;
  /** Present when the read token must match this startable revision. */
  readonly readTokenRevision?: TrackedRevision | undefined;
  readonly clearEvidenceToken: boolean;
}

function isOlderRevision(tracked: BackendTaskStatusView | undefined, updatedAt: number): boolean {
  return tracked !== undefined && updatedAt < tracked.updatedAt;
}

function startableStatus(status: AssignedTask['status']): StartableBackendStatus | undefined {
  if (status === 'pending' || status === 'acknowledged') return status;
  return undefined;
}

/**
 * Tracks one feed task row. An older revision keeps the tracked view unchanged.
 * A startable status also moves the read-token revision; an in-progress or
 * non-active status ends the work-evidence episode.
 */
// fallow-ignore-next-line unused-export
export function planTaskStatusTracking(args: {
  tracked: BackendTaskStatusView | undefined;
  status: AssignedTask['status'];
  updatedAt: number;
}): TaskStatusTracking {
  if (isOlderRevision(args.tracked, args.updatedAt)) {
    return { view: args.tracked, clearEvidenceToken: false };
  }
  const startable = startableStatus(args.status);
  if (startable !== undefined) {
    return {
      view: { status: startable, updatedAt: args.updatedAt },
      readTokenRevision: { status: startable, updatedAt: args.updatedAt },
      clearEvidenceToken: false,
    };
  }
  if (args.status === 'in_progress') {
    return {
      view: { status: 'in_progress', updatedAt: args.updatedAt },
      clearEvidenceToken: true,
    };
  }
  return { view: undefined, clearEvidenceToken: true };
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

function planDroppedTrackingKeys(args: {
  trackedBackendStatuses: ReadonlyMap<string, BackendTaskStatusView>;
  readIntentTokens: ReadonlyMap<string, string>;
  workEvidenceKeys: Iterable<string>;
  snapshotKeys: ReadonlySet<string>;
}): { nextBackendStatuses: Map<string, BackendTaskStatusView>; droppedKeys: string[] } {
  const nextBackendStatuses = new Map(args.trackedBackendStatuses);
  const trackedKeys = new Set<string>([
    ...args.trackedBackendStatuses.keys(),
    ...args.workEvidenceKeys,
    ...args.readIntentTokens.keys(),
  ]);
  const droppedKeys: string[] = [];
  for (const key of trackedKeys) {
    if (args.snapshotKeys.has(key)) continue;
    nextBackendStatuses.delete(key);
    droppedKeys.push(key);
  }
  return { nextBackendStatuses, droppedKeys };
}

function writeTrackedStatus(
  statuses: Map<string, BackendTaskStatusView>,
  key: string,
  view: BackendTaskStatusView | undefined
): void {
  if (view === undefined) statuses.delete(key);
  else statuses.set(key, view);
}

function addStaleReadToken(args: {
  pruned: Set<string>;
  readIntentTokens: ReadonlyMap<string, string>;
  key: string;
  revision: TrackedRevision | undefined;
}): void {
  if (args.revision === undefined) return;
  const token = args.readIntentTokens.get(args.key);
  if (shouldPruneTaskReadIntentToken(token, args.revision.status, args.revision.updatedAt)) {
    args.pruned.add(args.key);
  }
}

function planTaskTransitions(args: {
  tasks: readonly AssignedTask[];
  nextBackendStatuses: Map<string, BackendTaskStatusView>;
  readIntentTokens: ReadonlyMap<string, string>;
}): { clearedKeys: string[]; prunedReadTokenKeys: string[] } {
  const clearedKeys = new Set<string>();
  const prunedReadTokenKeys = new Set<string>();
  for (const task of args.tasks) {
    const key = redeliveryKey(task.chatroomId, task.agentConfig.role, task.taskId);
    const tracking = planTaskStatusTracking({
      tracked: args.nextBackendStatuses.get(key),
      status: task.status,
      updatedAt: task.updatedAt,
    });
    writeTrackedStatus(args.nextBackendStatuses, key, tracking.view);
    if (tracking.clearEvidenceToken) clearedKeys.add(key);
    addStaleReadToken({
      pruned: prunedReadTokenKeys,
      readIntentTokens: args.readIntentTokens,
      key,
      revision: tracking.readTokenRevision,
    });
  }
  return { clearedKeys: [...clearedKeys], prunedReadTokenKeys: [...prunedReadTokenKeys] };
}

function planWatchDecisions(tasks: readonly AssignedTask[]): TaskWatchDecision[] {
  return tasks.map((task) => ({
    task,
    watchPending: isDeliverableTaskStatus(task.status),
    watchInProgress: task.status === 'in_progress',
  }));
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
  const previousByKey = previousTasksByKey(args.previousTasks);
  const { snapshotKeys, adoptedTasks } = collectSnapshotKeys(args.tasks, previousByKey);
  const { nextBackendStatuses, droppedKeys } = planDroppedTrackingKeys({
    trackedBackendStatuses: args.trackedBackendStatuses,
    readIntentTokens: args.readIntentTokens,
    workEvidenceKeys: args.workEvidenceKeys,
    snapshotKeys,
  });
  const { clearedKeys, prunedReadTokenKeys } = planTaskTransitions({
    tasks: args.tasks,
    nextBackendStatuses,
    readIntentTokens: args.readIntentTokens,
  });
  return {
    nextGroups,
    changedGroups,
    adoptedTasks,
    departedTasks: findDepartedTasks(previousByKey, snapshotKeys),
    nextBackendStatuses,
    clearedEvidenceTokenKeys: [...droppedKeys, ...clearedKeys],
    prunedReadTokenKeys,
    watchDecisions: planWatchDecisions(args.tasks),
  };
}
