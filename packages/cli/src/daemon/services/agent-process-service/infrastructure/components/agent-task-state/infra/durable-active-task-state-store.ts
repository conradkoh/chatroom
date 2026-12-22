import type { TaskStateRepository } from '../../../../../../infrastructure/inbox/task-state-repository.js';
import type { ActiveTaskState } from '../entities/active-task-state.js';
import type { ActiveTaskStateStore } from '../interfaces/active-task-state-store.js';

function toActiveTaskState(marker: {
  chatroomId: string;
  role: string;
  taskId: string;
}): ActiveTaskState {
  return { chatroomId: marker.chatroomId, role: marker.role, taskId: marker.taskId };
}

/**
 * Active-task marker store backed by the durable task state repository. A
 * marker started before a crash is restored on the next daemon boot.
 */
export function createDurableActiveTaskStateStore(
  repository: TaskStateRepository
): ActiveTaskStateStore {
  return {
    get: (key) => {
      const marker = repository.getActiveTask(key.chatroomId, key.role);
      return marker ? toActiveTaskState(marker) : undefined;
    },
    start: (input) =>
      toActiveTaskState(
        repository.startActiveTask({
          chatroomId: input.chatroomId,
          role: input.role,
          taskId: input.taskId,
          startedAt: Date.now(),
        })
      ),
    clear: (key) => repository.clearActiveTask(key.chatroomId, key.role),
    clearAll: () => repository.clearAllActiveTasks(),
  };
}
