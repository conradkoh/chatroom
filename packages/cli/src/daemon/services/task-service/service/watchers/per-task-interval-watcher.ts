import type { AssignedTask } from '../../../../domain/entities/assigned-task.js';
import type { TaskInboxStateReader } from '../../../../infrastructure/inbox/task-inbox-state.js';

export interface PerTaskIntervalWatcher {
  /** Starts a periodic timer for one task identity unless a timer exists already. */
  watch(task: AssignedTask): void;
  /** Stops the timer for one task identity. */
  clear(chatroomId: string, role: string, taskId: string): void;
  /** Stops every timer for one role. */
  clearRole(chatroomId: string, role: string): void;
  /** Number of live timers for one role. */
  countForRole(chatroomId: string, role: string): number;
  /** Stops all timers when the owning service shuts down. */
  stop(): void;
}

/**
 * Per-task periodic timer registry keyed by `chatroom:role:task`.
 *
 * `watch` arms one timer for a task the caller owns. Each tick re-reads the
 * task from the daemon task state and asks `shouldNotify` whether the tick
 * still applies; when it does not, the timer stops. This keeps the state read
 * and the timer lifecycle in one place so each watcher only states its status
 * and notification policy.
 */
export function createPerTaskIntervalWatcher(deps: {
  taskState: TaskInboxStateReader;
  isStopped: () => boolean;
  intervalMs: number;
  /** True when `watch` arms a timer for this task. */
  shouldWatch: (task: AssignedTask) => boolean;
  /** True when one tick must notify for this task; false stops the timer. */
  shouldNotify: (task: AssignedTask) => boolean;
  notify: (task: AssignedTask) => Promise<void>;
  onError: (error: unknown) => void;
}): PerTaskIntervalWatcher {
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
      if (!deps.shouldWatch(task)) return;
      const key = taskKey(task.chatroomId, task.agentConfig.role, task.taskId);
      if (timers.has(key)) return;

      // fallow-ignore-next-line complexity
      const timer = setInterval(() => {
        const currentTask = deps.taskState.getForRole(
          task.chatroomId,
          task.agentConfig.role,
          task.taskId
        );
        if (deps.isStopped() || !currentTask || !deps.shouldNotify(currentTask)) {
          clear(task.chatroomId, task.agentConfig.role, task.taskId);
          return;
        }

        void deps.notify(currentTask).catch(deps.onError);
      }, deps.intervalMs);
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
