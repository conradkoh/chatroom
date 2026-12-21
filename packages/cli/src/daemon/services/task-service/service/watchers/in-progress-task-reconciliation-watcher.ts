import { IN_PROGRESS_TASK_RECHECK_MS } from '@workspace/backend/config/reliability.js';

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
  const intervalMs = deps.intervalMs ?? IN_PROGRESS_TASK_RECHECK_MS;
  const now = deps.now ?? (() => Date.now());
  const timers = new Map<string, ReturnType<typeof setInterval>>();

  const taskKey = (chatroomId: string, role: string, taskId: string): string =>
    `${chatroomId}:${role.toLowerCase()}:${taskId}`;

  const clear = (chatroomId: string, role: string, taskId: string): void => {
    const key = taskKey(chatroomId, role, taskId);
    const timer = timers.get(key);
    if (timer) clearInterval(timer);
    timers.delete(key);
  };

  const rolePrefix = (chatroomId: string, role: string): string =>
    `${chatroomId}:${role.toLowerCase()}:`;

  const clearRole = (chatroomId: string, role: string): void => {
    const prefix = rolePrefix(chatroomId, role);
    for (const key of [...timers.keys()]) {
      if (!key.startsWith(prefix)) continue;
      const timer = timers.get(key);
      if (timer) clearInterval(timer);
      timers.delete(key);
    }
  };

  const countForRole = (chatroomId: string, role: string): number => {
    const prefix = rolePrefix(chatroomId, role);
    let count = 0;
    for (const key of timers.keys()) if (key.startsWith(prefix)) count += 1;
    return count;
  };

  return {
    // fallow-ignore-next-line complexity
    watch: (task) => {
      if (task.status !== 'in_progress') return;
      const key = taskKey(task.chatroomId, task.agentConfig.role, task.taskId);
      if (timers.has(key)) return;

      // fallow-ignore-next-line complexity
      const timer = setInterval(() => {
        const currentTask = deps.taskState.getForRole(
          task.chatroomId,
          task.agentConfig.role,
          task.taskId
        );
        if (
          deps.isStopped() ||
          !currentTask ||
          currentTask.status !== 'in_progress' ||
          !deps.shouldRecheck(currentTask, now())
        ) {
          clear(task.chatroomId, task.agentConfig.role, task.taskId);
          return;
        }

        void deps
          .notify({
            kind: 'in-progress-recheck',
            task: currentTask,
          })
          .catch((error: unknown) => {
            console.warn('[TaskService] in-progress task re-check failed:', error);
          });
      }, intervalMs);
      timer.unref?.();
      timers.set(key, timer);
    },
    clear,
    clearRole,
    countForRole,
    stop: () => {
      for (const timer of timers.values()) clearInterval(timer);
      timers.clear();
    },
  };
}
