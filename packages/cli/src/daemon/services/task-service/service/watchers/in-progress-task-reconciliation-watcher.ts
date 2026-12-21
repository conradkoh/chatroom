import { IN_PROGRESS_TASK_RECHECK_MS } from '@workspace/backend/config/reliability.js';

import { createPerTaskIntervalWatcher } from './per-task-interval-watcher.js';
import type { AssignedTask } from '../../../../domain/entities/assigned-task.js';
import type { TaskInboxStateReader } from '../../../../infrastructure/inbox/task-inbox-state.js';

export interface InProgressTaskReconciliationWatcher {
  /** Starts a periodic re-check timer for an in_progress task if absent already. */
  watch(task: AssignedTask): void;
  /** Stops the re-check timer for one task identity. */
  clear(chatroomId: string, role: string, taskId: string): void;
  /** Stops every re-check timer for one role. */
  clearRole(chatroomId: string, role: string): void;
  /** Number of live re-check timers for one role. */
  countForRole(chatroomId: string, role: string): number;
  /** Stops all re-check timers when the task service shuts down. */
  stop(): void;
}

/**
 * Watches `in_progress` tasks for a periodic safety net.
 *
 * While a task stays `in_progress`, each tick re-reads the task from the
 * daemon task state and asks `shouldRecheck` whether the task still needs a
 * re-check. It then emits an `in-progress-recheck` notification so the agent
 * work manager re-enters the existing uncovered-turn ladder. It stops the
 * timer when the task leaves `in_progress`, when `shouldRecheck` returns
 * false, or when the role or service clears it.
 */
export function createInProgressTaskReconciliationWatcher(deps: {
  taskState: TaskInboxStateReader;
  notify: (notification: {
    readonly kind: 'in-progress-recheck';
    readonly task: AssignedTask;
  }) => Promise<void>;
  isStopped: () => boolean;
  shouldRecheck: (task: AssignedTask, now: number) => boolean;
  intervalMs?: number;
  now?: () => number;
}): InProgressTaskReconciliationWatcher {
  const now = deps.now ?? (() => Date.now());
  return createPerTaskIntervalWatcher({
    taskState: deps.taskState,
    isStopped: deps.isStopped,
    intervalMs: deps.intervalMs ?? IN_PROGRESS_TASK_RECHECK_MS,
    shouldWatch: (task) => task.status === 'in_progress',
    shouldNotify: (task) => task.status === 'in_progress' && deps.shouldRecheck(task, now()),
    notify: (task) => deps.notify({ kind: 'in-progress-recheck', task }),
    onError: (error) => console.warn('[TaskService] in-progress task re-check failed:', error),
  });
}
