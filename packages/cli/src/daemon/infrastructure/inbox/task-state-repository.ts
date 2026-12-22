/**
 * Durable task state repository port and shared policy.
 *
 * The repository owns the daemon task read model (tasks and tombstones), the
 * turn-failure attempts that bound redelivery, and the active-task marker.
 * The policy lives here once; storage adapters supply the raw rows (SQLite in
 * the daemon, Maps as the test default). A restarted daemon reads the same
 * state from `task-state.sqlite`.
 */
import type { AssignedTask } from '../../domain/entities/assigned-task.js';
import type { UncoveredTurnLadderEntry } from '../../domain/entities/uncovered-turn-ladder.js';

export type TaskStateApplicationResult = 'applied' | 'stale' | 'tombstoned';

/** Durable per-task attempt state. Every field survives a daemon restart. */
export interface TaskAttemptRecord {
  readonly failures: number;
  readonly ladder?: UncoveredTurnLadderEntry | undefined;
  readonly parked: boolean;
}

/** One task's attempt state with its key, for role-scoped counts. */
export interface TaskAttemptState extends TaskAttemptRecord {
  readonly key: string;
}

/** The active-task marker for one (chatroom, role) pair. */
export interface TaskActiveMarker {
  readonly chatroomId: string;
  readonly role: string;
  readonly taskId: string;
  readonly startedAt: number;
}

/**
 * Durable task state behind the task service and active-task marker service.
 *
 * All methods are synchronous: the SQLite adapter uses `DatabaseSync` and the
 * task service reads this state inside synchronous decision paths.
 */
export interface TaskStateRepository {
  isInitialized(): boolean;
  /** Clears every task row, then applies the snapshot and marks the store initialized. */
  replace(tasks: readonly AssignedTask[]): void;
  /**
   * Clears the stream-fed mirror: every task row and tombstone. A rebound
   * stream replays from zero and rebuilds it, so stale tombstones from the old
   * incarnation cannot block new rows.
   */
  clearStreamState(): void;
  getForRole(chatroomId: string, role: string, taskId: string): AssignedTask | null;
  listForRole(chatroomId: string, role: string): AssignedTask[];
  listAll(): AssignedTask[];
  upsert(task: AssignedTask): TaskStateApplicationResult;
  /** Reconciles the authoritative active snapshot; absent entries are tombstoned. */
  reconcileStatuses(tasks: readonly AssignedTask[]): void;
  replaceRole(chatroomId: string, role: string, tasks: readonly AssignedTask[]): void;
  clearRole(chatroomId: string, role: string): void;
  remove(chatroomId: string, role: string, taskId: string, updatedAt?: number): boolean;
  markStatus(
    chatroomId: string,
    role: string,
    taskId: string,
    status: AssignedTask['status'],
    updatedAt: number
  ): boolean;

  /** Increments one task key's failure count and returns the new count. */
  recordFailedTurn(taskKey: string): number;
  failureCount(taskKey: string): number | undefined;
  clearFailureCount(taskKey: string): void;
  ladderEntry(taskKey: string): UncoveredTurnLadderEntry | undefined;
  setLadderEntry(taskKey: string, entry: UncoveredTurnLadderEntry): void;
  clearLadderEntry(taskKey: string): void;
  isRedeliveryExhausted(taskKey: string): boolean;
  markRedeliveryExhausted(taskKey: string): void;
  clearRedeliveryExhausted(taskKey: string): void;
  listAttempts(): readonly TaskAttemptState[];
  clearAttempt(taskKey: string): void;
  clearAttemptsWithPrefix(prefix: string): void;

  getActiveTask(chatroomId: string, role: string): TaskActiveMarker | undefined;
  startActiveTask(input: {
    chatroomId: string;
    role: string;
    taskId: string;
    startedAt: number;
  }): TaskActiveMarker;
  clearActiveTask(chatroomId: string, role: string): boolean;
  clearAllActiveTasks(): number;

  close(): void;
}

/** Raw row storage the repository policy reads and writes. */
export interface TaskStateStorage {
  listTasks(): AssignedTask[];
  listTasksForRole(chatroomId: string, role: string): AssignedTask[];
  getTask(taskId: string, role: string): AssignedTask | null;
  putTask(task: AssignedTask): void;
  deleteTask(taskId: string, role: string): void;
  clearTasks(): void;
  clearTombstones(): void;
  readTombstone(taskKey: string): number | undefined;
  writeTombstone(taskKey: string, updatedAt: number): void;
  readAttempt(taskKey: string): TaskAttemptRecord | undefined;
  writeAttempt(taskKey: string, record: TaskAttemptRecord): void;
  deleteAttempt(taskKey: string): void;
  listAttemptKeys(): string[];
  readMarker(chatroomId: string, role: string): TaskActiveMarker | undefined;
  writeMarker(marker: TaskActiveMarker): void;
  deleteMarker(chatroomId: string, role: string): boolean;
  clearMarkers(): number;
  readInitialized(): boolean;
  writeInitialized(): void;
  close(): void;
}

export function normalizeTaskRole(role: string): string {
  return role.toLowerCase();
}

/** Stable task and tombstone key; role case is ignored. */
function taskStateKey(taskId: string, role: string): string {
  return `${taskId}:${normalizeTaskRole(role)}`;
}

/**
 * Whether a post-backend-success status patch is stale relative to the
 * locally applied inbox state: strictly older timestamps never regress newer
 * state, and an equal-timestamp terminal (`completed`) task is never
 * regressed to a non-terminal status.
 */
function isStaleStatusPatch(
  current: AssignedTask,
  status: AssignedTask['status'],
  updatedAt: number
): boolean {
  if (current.updatedAt > updatedAt) return true;
  return (
    current.updatedAt === updatedAt &&
    // Widened: hydrated rows are typed active-only, but a terminal row at the
    // same timestamp must still win over a stale pending recovery.
    (current.status as string) === 'completed' &&
    (status as string) !== 'completed'
  );
}

function taskKeyOf(task: AssignedTask): string {
  return taskStateKey(task.taskId, task.agentConfig.role);
}

/** Builds the repository policy over one storage adapter. */
export function createTaskStateRepositoryFromStorage(
  storage: TaskStateStorage
): TaskStateRepository {
  const writeTombstoneFloor = (key: string, updatedAt: number): void => {
    const current = storage.readTombstone(key);
    if (current === undefined || updatedAt > current) storage.writeTombstone(key, updatedAt);
  };

  const isTombstoned = (task: AssignedTask): boolean => {
    const tombstoneAt = storage.readTombstone(taskKeyOf(task));
    return tombstoneAt !== undefined && task.updatedAt <= tombstoneAt;
  };

  const upsertOne = (task: AssignedTask): TaskStateApplicationResult => {
    if (isTombstoned(task)) return 'tombstoned';
    const current = storage.getTask(task.taskId, task.agentConfig.role);
    if (current && isStaleStatusPatch(current, task.status, task.updatedAt)) return 'stale';
    storage.putTask(task);
    return 'applied';
  };

  /** A remove for a missing row still records the tombstone when a revision is known. */
  const tombstoneMissingTask = (taskId: string, role: string, updatedAt?: number): boolean => {
    if (updatedAt !== undefined) writeTombstoneFloor(taskStateKey(taskId, role), updatedAt);
    return false;
  };

  const remove = (
    chatroomId: string,
    role: string,
    taskId: string,
    updatedAt?: number
  ): boolean => {
    const task = storage.getTask(taskId, role);
    if (task === null) return tombstoneMissingTask(taskId, role, updatedAt);
    if (task.chatroomId !== chatroomId) return false;
    writeTombstoneFloor(taskStateKey(taskId, role), updatedAt ?? task.updatedAt);
    storage.deleteTask(taskId, role);
    return true;
  };

  const markStatus = (
    chatroomId: string,
    role: string,
    taskId: string,
    status: AssignedTask['status'],
    updatedAt: number
  ): boolean => {
    const task = storage.getTask(taskId, role);
    if (!task || task.chatroomId !== chatroomId) return false;
    if (isStaleStatusPatch(task, status, updatedAt)) return false;
    storage.putTask({ ...task, status, updatedAt });
    return true;
  };

  const writeAttempt = (taskKey: string, record: TaskAttemptRecord): void => {
    if (record.failures === 0 && record.ladder === undefined && !record.parked) {
      storage.deleteAttempt(taskKey);
      return;
    }
    storage.writeAttempt(taskKey, record);
  };

  const updateAttempt = (
    taskKey: string,
    update: (current: TaskAttemptRecord) => TaskAttemptRecord
  ): void => {
    const current = storage.readAttempt(taskKey) ?? { failures: 0, parked: false };
    writeAttempt(taskKey, update(current));
  };

  return {
    isInitialized: () => storage.readInitialized(),
    replace: (tasks) => {
      storage.clearTasks();
      for (const task of tasks) upsertOne(task);
      storage.writeInitialized();
    },
    clearStreamState: () => {
      storage.clearTasks();
      storage.clearTombstones();
    },
    getForRole: (chatroomId, role, taskId) => {
      const task = storage.getTask(taskId, role);
      return task?.chatroomId === chatroomId ? task : null;
    },
    listForRole: (chatroomId, role) => storage.listTasksForRole(chatroomId, role),
    listAll: () => storage.listTasks(),
    upsert: upsertOne,
    // fallow-ignore-next-line complexity
    reconcileStatuses: (tasks) => {
      const byKey = new Map(tasks.map((task) => [taskKeyOf(task), task] as const));
      for (const current of storage.listTasks()) {
        const key = taskKeyOf(current);
        if (byKey.has(key)) continue;
        writeTombstoneFloor(key, current.updatedAt);
        storage.deleteTask(current.taskId, current.agentConfig.role);
      }
      for (const task of byKey.values()) {
        if (storage.getTask(task.taskId, task.agentConfig.role)) {
          markStatus(
            task.chatroomId,
            task.agentConfig.role,
            task.taskId,
            task.status,
            task.updatedAt
          );
        } else {
          upsertOne(task);
        }
      }
    },
    replaceRole: (chatroomId, role, tasks) => {
      const roleLower = normalizeTaskRole(role);
      const scoped = tasks.filter(
        (task) =>
          task.chatroomId === chatroomId && normalizeTaskRole(task.agentConfig.role) === roleLower
      );
      const keepKeys = scoped.map(taskKeyOf);
      for (const current of storage.listTasksForRole(chatroomId, role)) {
        if (keepKeys.includes(taskKeyOf(current))) continue;
        remove(chatroomId, role, current.taskId, current.updatedAt);
      }
      for (const task of scoped) upsertOne(task);
    },
    clearRole: (chatroomId, role) => {
      for (const task of storage.listTasksForRole(chatroomId, role)) {
        remove(chatroomId, role, task.taskId, task.updatedAt);
      }
    },
    remove,
    markStatus,

    recordFailedTurn: (taskKey) => {
      const current = storage.readAttempt(taskKey) ?? { failures: 0, parked: false };
      const next: TaskAttemptRecord = { ...current, failures: current.failures + 1 };
      storage.writeAttempt(taskKey, next);
      return next.failures;
    },
    failureCount: (taskKey) => storage.readAttempt(taskKey)?.failures,
    clearFailureCount: (taskKey) => {
      updateAttempt(taskKey, (current) => ({ ...current, failures: 0 }));
    },
    ladderEntry: (taskKey) => storage.readAttempt(taskKey)?.ladder,
    setLadderEntry: (taskKey, entry) => {
      updateAttempt(taskKey, (current) => ({ ...current, ladder: entry }));
    },
    clearLadderEntry: (taskKey) => {
      updateAttempt(taskKey, (current) => ({ failures: current.failures, parked: current.parked }));
    },
    isRedeliveryExhausted: (taskKey) => storage.readAttempt(taskKey)?.parked ?? false,
    markRedeliveryExhausted: (taskKey) => {
      updateAttempt(taskKey, (current) => ({ ...current, parked: true }));
    },
    clearRedeliveryExhausted: (taskKey) => {
      updateAttempt(taskKey, (current) => ({ ...current, parked: false }));
    },
    listAttempts: () =>
      storage.listAttemptKeys().flatMap((key) => {
        const record = storage.readAttempt(key);
        return record === undefined ? [] : [{ key, ...record }];
      }),
    clearAttempt: (taskKey) => storage.deleteAttempt(taskKey),
    clearAttemptsWithPrefix: (prefix) => {
      for (const key of storage.listAttemptKeys()) {
        if (key.startsWith(prefix)) storage.deleteAttempt(key);
      }
    },

    getActiveTask: (chatroomId, role) => storage.readMarker(chatroomId, role),
    startActiveTask: (input) => {
      const marker: TaskActiveMarker = {
        chatroomId: input.chatroomId,
        role: input.role,
        taskId: input.taskId,
        startedAt: input.startedAt,
      };
      storage.writeMarker(marker);
      return marker;
    },
    clearActiveTask: (chatroomId, role) => storage.deleteMarker(chatroomId, role),
    clearAllActiveTasks: () => storage.clearMarkers(),

    close: () => storage.close(),
  };
}

/** In-memory row storage. Used by tests and by compositions that pass no store. */
function createInMemoryTaskStateStorage(): TaskStateStorage {
  const tasks = new Map<string, AssignedTask>();
  const tombstones = new Map<string, number>();
  const attempts = new Map<string, TaskAttemptRecord>();
  const markers = new Map<string, TaskActiveMarker>();
  let initialized = false;

  const markerKey = (chatroomId: string, role: string): string =>
    `${chatroomId}:${normalizeTaskRole(role)}`;

  return {
    listTasks: () => [...tasks.values()],
    listTasksForRole: (chatroomId, role) => {
      const roleLower = normalizeTaskRole(role);
      return [...tasks.values()].filter(
        (task) =>
          task.chatroomId === chatroomId && normalizeTaskRole(task.agentConfig.role) === roleLower
      );
    },
    getTask: (taskId, role) => tasks.get(taskStateKey(taskId, role)) ?? null,
    putTask: (task) => {
      tasks.set(taskKeyOf(task), task);
    },
    deleteTask: (taskId, role) => {
      tasks.delete(taskStateKey(taskId, role));
    },
    clearTasks: () => {
      tasks.clear();
    },
    clearTombstones: () => {
      tombstones.clear();
    },
    readTombstone: (taskKey) => tombstones.get(taskKey),
    writeTombstone: (taskKey, updatedAt) => {
      tombstones.set(taskKey, updatedAt);
    },
    readAttempt: (taskKey) => attempts.get(taskKey),
    writeAttempt: (taskKey, record) => {
      attempts.set(taskKey, record);
    },
    deleteAttempt: (taskKey) => {
      attempts.delete(taskKey);
    },
    listAttemptKeys: () => [...attempts.keys()],
    readMarker: (chatroomId, role) => markers.get(markerKey(chatroomId, role)),
    writeMarker: (marker) => {
      markers.set(markerKey(marker.chatroomId, marker.role), marker);
    },
    deleteMarker: (chatroomId, role) => markers.delete(markerKey(chatroomId, role)),
    clearMarkers: () => {
      const count = markers.size;
      markers.clear();
      return count;
    },
    readInitialized: () => initialized,
    writeInitialized: () => {
      initialized = true;
    },
    close: () => undefined,
  };
}

/** In-memory task state repository; the default for tests and bare compositions. */
export function createInMemoryTaskStateRepository(): TaskStateRepository {
  return createTaskStateRepositoryFromStorage(createInMemoryTaskStateStorage());
}
