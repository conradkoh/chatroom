/**
 * Pure task-change application for the daemon task store snapshot.
 *
 * One task change either upserts or removes one task's active row. Applying it
 * to the current snapshot lets the existing reconciliation plan adopted and
 * departed tasks, watchers, and feed-change notifications unchanged.
 */
import type { AssignedTask } from '../entities/assigned-task.js';
import type { TaskChangeStreamEntry } from '../entities/machine-action-stream.js';

/** True when a local row is the task the change names. */
function isChangedTask(task: AssignedTask, entry: TaskChangeStreamEntry): boolean {
  return task.chatroomId === entry.chatroomId && task.taskId === entry.taskId;
}

/**
 * Returns the snapshot with one change applied. A delete or a null task view
 * removes the task; an upsert replaces any row for that task with the new one.
 */
export function applyTaskChangeToSnapshot(
  tasks: readonly AssignedTask[],
  entry: TaskChangeStreamEntry
): AssignedTask[] {
  const remaining = tasks.filter((task) => !isChangedTask(task, entry));
  if (entry.op === 'delete' || entry.task === null) return remaining;
  return [...remaining, entry.task];
}
