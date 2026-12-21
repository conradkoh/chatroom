import { NATIVE_DELIVERY_RECONCILE_MS } from '@workspace/backend/config/reliability.js';

import { createPerTaskIntervalWatcher } from './per-task-interval-watcher.js';
import type { AssignedTask } from '../../../../domain/entities/assigned-task.js';
import type { TaskInboxStateReader } from '../../../../infrastructure/inbox/task-inbox-state.js';

export interface PendingTaskReconciliationWatcher {
  /** Starts a 10-second fallback timer for a deliverable task if absent already. */
  watch(task: AssignedTask): void;
  /** Stops the fallback timer for one task identity. */
  clear(chatroomId: string, role: string, taskId: string): void;
  /** Stops every fallback timer for one role. */
  clearRole(chatroomId: string, role: string): void;
  /** Number of live fallback timers for one role. */
  countForRole(chatroomId: string, role: string): number;
  /** Stops all task timers when the task service shuts down. */
  stop(): void;
}

const isDeliverable = (task: AssignedTask): boolean =>
  task.status === 'pending' || task.status === 'acknowledged';

/**
 * Watches task-record status for delivery fallback.
 *
 * This is not a status-feed retry. It is a per-task safety net: while a task
 * remains `pending` or `acknowledged`, every 10-second tick reads the current
 * task from the daemon task state and the latest agent configuration, then
 * emits a normal reconciliation notification. It stops as soon as the task is
 * removed or changes status, so feed changes remain the fast path and this
 * watcher only provides recovery when a feed change was missed or a transient
 * operation failed.
 */
export function createPendingTaskReconciliationWatcher(deps: {
  taskState: TaskInboxStateReader;
  notify: (notification: {
    readonly kind: 'periodic-reconcile';
    readonly task: AssignedTask;
  }) => Promise<void>;
  isStopped: () => boolean;
}): PendingTaskReconciliationWatcher {
  return createPerTaskIntervalWatcher({
    taskState: deps.taskState,
    isStopped: deps.isStopped,
    intervalMs: NATIVE_DELIVERY_RECONCILE_MS,
    shouldWatch: isDeliverable,
    shouldNotify: isDeliverable,
    notify: (task) => deps.notify({ kind: 'periodic-reconcile', task }),
    onError: (error) => console.warn('[TaskService] periodic task reconciliation failed:', error),
  });
}
