import { ACTIVE_TASK_STATUSES } from '../../../../domain/entities/assigned-task.js';
import type {
  AssignedTaskLookupResult,
  AssignedTaskWithContent,
} from '../../../../domain/entities/assigned-task.js';
import type {
  NativeDeliveryPromptSource,
  NativeTaskDeliveryGateway,
} from '../../service/ports/native-task-delivery.js';
import type {
  TaskDeliveryExpectedRevision,
  TaskDeliveryOperations,
} from '../../service/ports/task-delivery-operations.js';
import type {
  TaskDeliverySnapshot,
  TaskDeliverySnapshotStats,
  TaskDeliverySnapshotStore,
} from '../../service/ports/task-delivery-snapshot.js';

function normalizeRole(role: string): string {
  return role.trim().toLowerCase();
}

function belongsToChatroom(
  task: AssignedTaskWithContent | null,
  chatroomId: string
): task is AssignedTaskWithContent {
  return task !== null && task.chatroomId === chatroomId;
}

/**
 * Fast-path reader around the Convex delivery gateway. Both reads consult the
 * staged snapshot first, then fall through to the unchanged gateway calls.
 */
export interface StagedTaskDeliveryReader extends NativeDeliveryPromptSource {
  loadAssignedTaskForAction: TaskDeliveryOperations['loadAssignedTaskForAction'];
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

  const isUsableSnapshot = (
    snapshot: TaskDeliverySnapshot,
    expected: { chatroomId: string; role: string; taskId: string }
  ): boolean => {
    if (!matchesOwnership(snapshot.task, expected)) return false;
    if (!(ACTIVE_TASK_STATUSES as readonly string[]).includes(snapshot.task.status)) return false;
    return true;
  };

  const matchesRevision = (
    task: { readonly status: string; readonly updatedAt: number },
    expectedRevision: TaskDeliveryExpectedRevision | undefined
  ): boolean =>
    expectedRevision === undefined ||
    (task.status === expectedRevision.status && task.updatedAt === expectedRevision.updatedAt);

  /**
   * Whether the backend row is consistent with the local notification
   * revision. The daemon owns the task status, so the backend row lags behind a
   * local claim until its projection lands; an older row is not stale. A
   * strictly newer row means another writer moved the task past the
   * notification, so the notification is stale.
   */
  const matchesBackendRevision = (
    task: { readonly status: string; readonly updatedAt: number },
    expectedRevision: TaskDeliveryExpectedRevision | undefined
  ): boolean => {
    if (expectedRevision === undefined) return true;
    if (task.updatedAt < expectedRevision.updatedAt) return true;
    if (task.updatedAt > expectedRevision.updatedAt) return false;
    return task.status === expectedRevision.status;
  };

  const readSnapshot = (expected: {
    chatroomId: string;
    role: string;
    taskId: string;
    expectedRevision?: TaskDeliveryExpectedRevision | undefined;
  }): TaskDeliverySnapshot | undefined => {
    const snapshot = deps.snapshots.get(expected);
    if (!snapshot) return undefined;
    if (
      isUsableSnapshot(snapshot, expected) &&
      matchesRevision(snapshot.task, expected.expectedRevision)
    ) {
      return snapshot;
    }
    deps.snapshots.evict({
      chatroomId: expected.chatroomId,
      role: expected.role,
      taskId: expected.taskId,
    });
    return undefined;
  };

  return {
    async loadAssignedTaskForAction({
      chatroomId,
      role,
      taskId,
      expectedRevision,
    }): Promise<AssignedTaskLookupResult> {
      const snapshot = readSnapshot({ chatroomId, role, taskId, expectedRevision });
      if (snapshot) return { kind: 'found', task: snapshot.task };
      const task = await deps.gateway.loadAssignedTaskForAction({
        sessionId: deps.sessionId,
        machineId: deps.machineId,
        taskId,
        role,
      });
      if (!belongsToChatroom(task, chatroomId)) return { kind: 'missing' };
      // The authoritative record has moved past the notification revision, so
      // the notification is stale. Keep the local row; a later event carries
      // the new revision.
      if (!matchesBackendRevision(task, expectedRevision)) return { kind: 'stale_revision' };
      return { kind: 'found', task };
    },
    async loadDeliveryPrompt(args) {
      const snapshot = readSnapshot({
        chatroomId: args.chatroomId,
        role: args.role,
        taskId: args.taskId,
      });
      if (snapshot) return snapshot.prompt;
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
