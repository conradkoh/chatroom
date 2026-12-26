/**
 * Pure merge and summary policy for a daemon task-mirror snapshot reconcile.
 *
 * The snapshot is authoritative for membership. When the action stream applied
 * a task change while the snapshot fetch was in flight, removals are unsafe:
 * the snapshot may predate the stream arrival. The merge keeps those local
 * rows, prefers the newer revision per task, and reports how many removals
 * were skipped so the caller can expose the pass outcome.
 */
import type { AssignedTask } from '../entities/assigned-task.js';

/** Stable identity for one local task row across snapshot and stream views. */
function taskMirrorKey(task: AssignedTask): string {
  return `${task.chatroomId}:${task.taskId}:${task.agentConfig.role.toLowerCase()}`;
}

/** Result of merging a snapshot with concurrent local task rows. */
export interface MergedTaskMirrorSnapshot {
  readonly tasks: readonly AssignedTask[];
  /** Local rows absent from the snapshot that the merge preserved. */
  readonly removalsSkippedByEpoch: number;
}

function indexTasksByKey(tasks: readonly AssignedTask[]): Map<string, AssignedTask> {
  const byKey = new Map<string, AssignedTask>();
  for (const task of tasks) byKey.set(taskMirrorKey(task), task);
  return byKey;
}

/** Merges one local row; returns true when it was absent from the snapshot. */
function mergeLocalTask(byKey: Map<string, AssignedTask>, task: AssignedTask): boolean {
  const key = taskMirrorKey(task);
  const existing = byKey.get(key);
  if (existing === undefined) {
    byKey.set(key, task);
    return true;
  }
  if (task.updatedAt >= existing.updatedAt) byKey.set(key, task);
  return false;
}

/**
 * Merges the authoritative snapshot with local rows while preserving any task
 * the stream applied concurrently. On an equal revision the local row wins so
 * the older snapshot cannot regress it.
 */
export function mergeSnapshotWithLocalTasks(args: {
  readonly snapshot: readonly AssignedTask[];
  readonly localTasks: readonly AssignedTask[];
}): MergedTaskMirrorSnapshot {
  const byKey = indexTasksByKey(args.snapshot);
  let removalsSkippedByEpoch = 0;
  for (const task of args.localTasks) {
    if (mergeLocalTask(byKey, task)) removalsSkippedByEpoch += 1;
  }
  return { tasks: [...byKey.values()], removalsSkippedByEpoch };
}

/** Outcome counts for one snapshot reconcile pass. */
export interface MirrorReconcilePassCounts {
  readonly added: number;
  readonly updated: number;
  readonly removed: number;
  readonly removalsSkippedByEpoch: number;
}

function hasChangedRevision(previous: AssignedTask, next: AssignedTask): boolean {
  return previous.status !== next.status || previous.updatedAt !== next.updatedAt;
}

/** Compares the local rows before and after a reconcile pass for diagnostics. */
export function summarizeMirrorReconcilePass(args: {
  readonly previousTasks: readonly AssignedTask[];
  readonly nextTasks: readonly AssignedTask[];
  readonly removalsSkippedByEpoch: number;
}): MirrorReconcilePassCounts {
  const previousByKey = indexTasksByKey(args.previousTasks);
  const nextByKey = indexTasksByKey(args.nextTasks);

  let added = 0;
  let updated = 0;
  for (const [key, next] of nextByKey) {
    const previous = previousByKey.get(key);
    if (previous === undefined) added += 1;
    else if (hasChangedRevision(previous, next)) updated += 1;
  }
  const removed = [...previousByKey.keys()].filter((key) => !nextByKey.has(key)).length;
  return {
    added,
    updated,
    removed,
    removalsSkippedByEpoch: args.removalsSkippedByEpoch,
  };
}
