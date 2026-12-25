// fallow-ignore-file unused-file complexity
/**
 * Test-only snapshot push helper for task-service suites.
 *
 * The daemon has no `listActive` snapshot watch: task state arrives as ordered
 * `task_change` entries. This helper converts a whole status snapshot into the
 * equivalent deltas and applies them through the real task-change applier, so
 * suites that reason in snapshots still exercise the stream seam.
 */
import type { AssignedTask } from '../../../../domain/entities/assigned-task.js';
import {
  createTaskChangeStreamApplier,
  type TaskChangeStreamHandler,
} from '../../../../domain/usecase/apply-task-change-stream-entry.js';

type TaskSnapshotService = TaskChangeStreamHandler & {
  listAllTasks(): readonly AssignedTask[];
};

function taskKey(task: AssignedTask): string {
  return `${task.chatroomId}:${task.taskId}:${task.agentConfig.role.toLowerCase()}`;
}

function signature(task: AssignedTask): string {
  return [
    task.taskId,
    task.chatroomId,
    task.status,
    task.assignedTo ?? '',
    task.updatedAt,
    task.createdAt,
    task.agentConfig.role.toLowerCase(),
    task.agentConfig.machineId,
    task.requestsNativeColdSession === true ? 'cold' : 'warm',
  ].join('\u0000');
}

export interface TaskChangeFeed {
  /** Applies the delta from the current local snapshot to `tasks`. */
  pushStatuses(tasks: readonly AssignedTask[]): void;
}

export function createTaskChangeFeed(service: TaskSnapshotService): TaskChangeFeed {
  const applier = createTaskChangeStreamApplier(service);
  let seq = 0;
  return {
    pushStatuses(tasks) {
      const current = new Map(service.listAllTasks().map((task) => [taskKey(task), task]));
      const next = new Map(tasks.map((task) => [taskKey(task), task]));
      for (const [key, task] of next) {
        const existing = current.get(key);
        if (existing && signature(existing) === signature(task)) continue;
        seq += 1;
        void applier.apply({
          seq,
          kind: 'task_change',
          chatroomId: task.chatroomId,
          taskId: task.taskId,
          role: task.agentConfig.role,
          op: 'upsert',
          task,
          origin: 'ingress',
        });
      }
      for (const [key, task] of current) {
        if (next.has(key)) continue;
        seq += 1;
        void applier.apply({
          seq,
          kind: 'task_change',
          chatroomId: task.chatroomId,
          taskId: task.taskId,
          role: task.agentConfig.role,
          op: 'delete',
          task: null,
          origin: 'legacy_transition',
        });
      }
    },
  };
}
