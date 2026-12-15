import { ACTIVE_TASK_STATUSES } from '../../../../domain/entities/assigned-task.js';
import type { AssignedTaskWithContent } from '../../../../domain/entities/assigned-task.js';
import type { NativeTaskDeliveryGateway } from '../../service/ports/native-task-delivery.js';
import type {
  TaskDeliverySnapshot,
  TaskDeliverySnapshotStats,
  TaskDeliverySnapshotStore,
} from '../../service/ports/task-delivery-snapshot.js';

function normalizeRole(role: string): string {
  return role.trim().toLowerCase();
}

export interface StagedTaskDeliveryReader {
  loadAssignedTaskForAction(args: {
    chatroomId: string;
    role: string;
    taskId: string;
  }): Promise<AssignedTaskWithContent | null>;
  loadDeliveryPrompt(args: {
    sessionId: string;
    chatroomId: string;
    role: string;
    taskId: string;
    convexUrl?: string;
  }): Promise<{ fullCliOutput: string; promptRecord?: { messageId: string } | undefined }>;
  evictSnapshot(args: { chatroomId: string; role: string; taskId: string }): void;
  stats(): TaskDeliverySnapshotStats;
}

/**
 * Serves staged target task content and delivery prompt from the shared
 * in-memory snapshot store, falling back to the existing Convex gateway when
 * the snapshot is missing, expired, foreign or invalid.
 */
export function createStagedTaskDeliveryReader(deps: {
  gateway: Pick<NativeTaskDeliveryGateway, 'loadAssignedTaskForAction' | 'loadDeliveryPrompt'>;
  snapshots: TaskDeliverySnapshotStore;
  sessionId: string;
  machineId: string;
}): StagedTaskDeliveryReader {
  // fallow-ignore-next-line complexity
  const matchesOwnership = (
    task: AssignedTaskWithContent,
    expected: { chatroomId: string; role: string; taskId: string }
  ): boolean => {
    if (task.taskId !== expected.taskId) return false;
    if (task.chatroomId !== expected.chatroomId) return false;
    if (task.agentConfig.machineId !== deps.machineId) return false;
    if (normalizeRole(task.agentConfig.role) !== normalizeRole(expected.role)) return false;
    return (
      task.assignedTo === undefined ||
      normalizeRole(task.assignedTo) === normalizeRole(expected.role)
    );
  };

  // fallow-ignore-next-line complexity
  const isUsableSnapshot = (
    snapshot: TaskDeliverySnapshot,
    expected: { chatroomId: string; role: string; taskId: string }
  ): boolean => {
    const { task, prompt } = snapshot;
    if (!task || !prompt) return false;
    if (typeof task.taskContent !== 'string') return false;
    if (typeof prompt.fullCliOutput !== 'string') return false;
    if (!matchesOwnership(task, expected)) return false;
    return (ACTIVE_TASK_STATUSES as readonly string[]).includes(task.status);
  };

  const takeSnapshot = (expected: {
    chatroomId: string;
    role: string;
    taskId: string;
  }): TaskDeliverySnapshot | undefined => {
    const snapshot = deps.snapshots.take(expected);
    if (!snapshot) return undefined;
    if (isUsableSnapshot(snapshot, expected)) return snapshot;
    deps.snapshots.evict(expected);
    return undefined;
  };

  return {
    async loadAssignedTaskForAction({ chatroomId, role, taskId }) {
      const snapshot = takeSnapshot({ chatroomId, role, taskId });
      if (snapshot) return snapshot.task;
      const task = await deps.gateway.loadAssignedTaskForAction({
        sessionId: deps.sessionId,
        machineId: deps.machineId,
        taskId,
        role,
      });
      return task?.chatroomId === chatroomId ? task : null;
    },
    async loadDeliveryPrompt(args) {
      const snapshot = takeSnapshot({
        chatroomId: args.chatroomId,
        role: args.role,
        taskId: args.taskId,
      });
      if (snapshot) {
        return {
          fullCliOutput: snapshot.prompt.fullCliOutput,
          ...(snapshot.prompt.promptRecord !== undefined
            ? { promptRecord: snapshot.prompt.promptRecord }
            : {}),
        };
      }
      return deps.gateway.loadDeliveryPrompt(args);
    },
    evictSnapshot(args) {
      deps.snapshots.evict(args);
    },
    stats() {
      return deps.snapshots.stats();
    },
  };
}
