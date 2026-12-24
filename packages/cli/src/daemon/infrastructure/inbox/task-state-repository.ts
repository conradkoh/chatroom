/**
 * Durable task state repository port and shared policy.
 *
 * The repository owns the daemon task read model (tasks, including completed
 * rows kept until pruned), the turn-failure attempts that bound redelivery,
 * and the active-task marker. The policy lives here once; storage adapters
 * supply the raw rows (SQLite in the daemon, Maps as the test default). A
 * restarted daemon reads the same state from `task-state.sqlite`.
 */
import { z } from 'zod';

import type { AssignedTask, TaskStatus } from '../../domain/entities/assigned-task.js';
import type {
  TaskProjectionFact,
  TaskProjectionOrder,
} from '../../domain/entities/task-projection.js';
import type { UncoveredTurnLadderEntry } from '../../domain/entities/uncovered-turn-ladder.js';

export type TaskStateApplicationResult = 'applied' | 'stale';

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

/** One pending projection row exactly as the storage adapter keeps it. */
export interface PendingTaskProjectionRow {
  readonly sequence: number;
  readonly factJson: string;
}

/** Outcome of one local claim written in the durable store. */
export type LocalTaskClaimOutcome =
  | { readonly kind: 'missing' }
  | { readonly kind: 'terminal'; readonly updatedAt: number }
  | { readonly kind: 'already-claimed' }
  | { readonly kind: 'claimed'; readonly projection: TaskProjectionFact };

/** Outcome of one local start written in the durable store. */
export type LocalTaskStartOutcome =
  | { readonly kind: 'missing' }
  | { readonly kind: 'terminal'; readonly updatedAt: number }
  | { readonly kind: 'already-started' }
  | { readonly kind: 'started'; readonly projection: TaskProjectionFact };

/** Outcome of one local release written in the durable store. */
export type LocalTaskReleaseOutcome =
  | { readonly kind: 'missing' }
  | { readonly kind: 'terminal'; readonly updatedAt: number }
  | { readonly kind: 'already-pending'; readonly updatedAt: number }
  | {
      readonly kind: 'released';
      readonly updatedAt: number;
      readonly projection: TaskProjectionFact;
    };

/** Outcome of one local completion written in the durable store. */
export type LocalTaskCompletionOutcome =
  | { readonly kind: 'missing' }
  | { readonly kind: 'already-completed'; readonly updatedAt: number }
  | {
      readonly kind: 'completed';
      readonly updatedAt: number;
      readonly projection: TaskProjectionFact;
    };

/** Outcome of one local team-switch reassignment written in the durable store. */
export type LocalTaskReassignmentOutcome =
  | { readonly kind: 'missing' }
  | { readonly kind: 'terminal'; readonly updatedAt: number }
  | { readonly kind: 'unchanged' }
  | {
      readonly kind: 'reassigned';
      readonly updatedAt: number;
      readonly projection: TaskProjectionFact;
    };

/** Persisted draft parsed at the storage boundary: one fact without its order. */
type TaskProjectionDraft = Omit<TaskProjectionFact, 'order'>;

// The schema annotation fails the type check if the enum drifts from the entity.
const taskProjectionDraftSchema: z.ZodType<TaskProjectionDraft> = z.object({
  machineId: z.string(),
  taskId: z.string(),
  status: z.enum(['pending', 'acknowledged', 'in_progress', 'completed']),
  occurredAt: z.number(),
  assignedTo: z.string().optional(),
  acknowledgedAt: z.number().optional(),
  startedAt: z.number().optional(),
  completedAt: z.number().optional(),
});

/** Parses one persisted projection draft and attaches its durable order. */
function parsePendingProjection(
  row: PendingTaskProjectionRow,
  journalId: string
): TaskProjectionFact {
  let raw: unknown;
  try {
    raw = JSON.parse(row.factJson);
  } catch {
    throw new Error('Invalid task projection outbox fact_json');
  }
  const parsed = taskProjectionDraftSchema.safeParse(raw);
  if (!parsed.success) throw new Error('Invalid task projection outbox fact_json');
  return { ...parsed.data, order: { journalId, sequence: row.sequence } };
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
   * Clears task rows that have no pending projection sync. Pending local
   * changes survive a stream rebind so the next stream replay cannot lose them.
   */
  clearStreamState(): void;
  /** Returns the row for the chatroom and role in any status, including `completed`. */
  getForRole(chatroomId: string, role: string, taskId: string): AssignedTask | null;
  /** Active rows for the chatroom and role. Completed rows are excluded. */
  listForRole(chatroomId: string, role: string): AssignedTask[];
  /** Every active task row. Completed rows are excluded. */
  listAll(): AssignedTask[];
  upsert(task: AssignedTask): TaskStateApplicationResult;
  /**
   * Reconciles the authoritative active snapshot: absent active rows are
   * removed and completed rows stay until pruned.
   */
  reconcileStatuses(tasks: readonly AssignedTask[]): void;
  replaceRole(chatroomId: string, role: string, tasks: readonly AssignedTask[]): void;
  clearRole(chatroomId: string, role: string): void;
  remove(chatroomId: string, role: string, taskId: string): boolean;
  /** Deletes completed rows that have no pending projection sync. */
  pruneSyncedCompleted(): number;
  markStatus(
    chatroomId: string,
    role: string,
    taskId: string,
    status: AssignedTask['status'],
    updatedAt: number
  ): boolean;
  /**
   * Claims one pending task for delivery in the local store and queues its
   * projection fact in the same durable write. Returns `missing` when no task
   * matches the chatroom and role, `terminal` when the row is completed, and
   * `already-claimed` when the task is no longer pending.
   */
  claimTaskLocally(input: {
    chatroomId: string;
    role: string;
    taskId: string;
    occurredAt: number;
  }): LocalTaskClaimOutcome;
  /**
   * Starts one task for delivery in the local store (acknowledged → in_progress)
   * and queues its projection fact in the same durable write. Returns `missing`
   * when no task matches the chatroom and role, `terminal` when the row is
   * completed, and `already-started` when the task is already in_progress.
   */
  startTaskLocally(input: {
    chatroomId: string;
    role: string;
    taskId: string;
    occurredAt: number;
  }): LocalTaskStartOutcome;
  /**
   * Releases one in-flight task back to `pending` in the local store
   * (acknowledged / in_progress → pending) and queues its projection fact in
   * the same durable write. Preserves `assignedTo` and the durable attempt
   * metadata. Returns `missing` when no task matches the chatroom and role,
   * `terminal` when the row is completed, and `already-pending` when the task
   * is already pending.
   */
  releaseTaskLocally(input: {
    chatroomId: string;
    role: string;
    taskId: string;
    occurredAt: number;
  }): LocalTaskReleaseOutcome;
  /**
   * Completes one task in the local store and queues its `completed` projection
   * fact with `completedAt` in the same durable write. The row stays with
   * `status: 'completed'` and its completion revision until pruned. Returns
   * `missing` when no task matches the chatroom and role, and
   * `already-completed` when the row is already completed.
   */
  completeTaskLocally(input: {
    chatroomId: string;
    role: string;
    taskId: string;
    occurredAt: number;
  }): LocalTaskCompletionOutcome;
  /**
   * Reassigns one local task to a new role under a team switch and queues its
   * `pending` projection fact with `assignedTo` in the same durable write. An
   * in-flight task returns to pending; a pending task only changes assignee.
   * Updates the row in place under its task id.
   */
  reassignTaskLocally(input: {
    chatroomId: string;
    role: string;
    taskId: string;
    assignedTo: string;
    occurredAt: number;
  }): LocalTaskReassignmentOutcome;
  /** Pending projection facts in durable order, oldest first. */
  listPendingProjections(): readonly TaskProjectionFact[];
  /** Removes one projection fact once the backend reports a terminal result. */
  acknowledgeProjection(order: TaskProjectionOrder): void;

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
  getTask(taskId: string): AssignedTask | null;
  putTask(task: AssignedTask): void;
  deleteTask(taskId: string): void;
  clearTasks(): void;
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
  /** Durable outbox journal id, created on first use. */
  readProjectionJournalId(): string;
  /** Appends one pending projection fact and returns its durable sequence. */
  enqueueProjection(factJson: string): number;
  /** Pending projection rows, oldest first. */
  listPendingProjections(): PendingTaskProjectionRow[];
  /** Deletes one projection row after a terminal backend result. */
  deleteProjection(sequence: number): void;
  close(): void;
}

export function normalizeTaskRole(role: string): string {
  return role.toLowerCase();
}

/** True for a status that remains in the active task read model. */
function isActiveLocalTaskStatus(status: TaskStatus): boolean {
  return status === 'pending' || status === 'acknowledged' || status === 'in_progress';
}

/**
 * True when an incoming row must not replace the local row: a lower revision
 * never wins, and a completed row never regresses at an equal revision.
 */
function isStaleIncoming(
  current: AssignedTask,
  incoming: { status: TaskStatus; updatedAt: number }
): boolean {
  if (incoming.updatedAt < current.updatedAt) return true;
  if (incoming.updatedAt > current.updatedAt) return false;
  return current.status === 'completed' && incoming.status !== 'completed';
}

/** Keeps local assignee and participant when an incoming feed row omits them. */
function mergeIncomingRow(current: AssignedTask, incoming: AssignedTask): AssignedTask {
  return {
    ...incoming,
    assignedTo: incoming.assignedTo ?? current.assignedTo,
    assignee: incoming.assignee ?? current.assignee,
    participant: incoming.participant ?? current.participant,
    requestsNativeColdSession:
      incoming.requestsNativeColdSession ?? current.requestsNativeColdSession,
  };
}

/** Builds the repository policy over one storage adapter. */
export function createTaskStateRepositoryFromStorage(
  storage: TaskStateStorage
): TaskStateRepository {
  const listTasksForRole = (chatroomId: string, role: string): AssignedTask[] => {
    const roleLower = normalizeTaskRole(role);
    return storage
      .listTasks()
      .filter(
        (task) =>
          task.chatroomId === chatroomId &&
          normalizeTaskRole(task.agentConfig.role) === roleLower
      );
  };

  const listActiveTasksForRole = (chatroomId: string, role: string): AssignedTask[] =>
    listTasksForRole(chatroomId, role).filter((task) => isActiveLocalTaskStatus(task.status));

  const listActiveTasks = (): AssignedTask[] =>
    storage.listTasks().filter((task) => isActiveLocalTaskStatus(task.status));

  /** The matching local row in any status, or null when chatroom or role differs. */
  const getTaskForRole = (
    chatroomId: string,
    role: string,
    taskId: string
  ): AssignedTask | null => {
    const task = storage.getTask(taskId);
    if (task === null) return null;
    if (task.chatroomId !== chatroomId) return null;
    return normalizeTaskRole(task.agentConfig.role) === normalizeTaskRole(role) ? task : null;
  };

  const upsertOne = (task: AssignedTask): TaskStateApplicationResult => {
    const current = storage.getTask(task.taskId);
    if (current !== null && isStaleIncoming(current, task)) return 'stale';
    storage.putTask(current !== null ? mergeIncomingRow(current, task) : task);
    return 'applied';
  };

  const remove = (chatroomId: string, role: string, taskId: string): boolean => {
    const task = getTaskForRole(chatroomId, role, taskId);
    if (task === null) return false;
    storage.deleteTask(taskId);
    return true;
  };

  const markStatus = (
    chatroomId: string,
    role: string,
    taskId: string,
    status: AssignedTask['status'],
    updatedAt: number
  ): boolean => {
    const task = getTaskForRole(chatroomId, role, taskId);
    if (task === null) return false;
    if (isStaleIncoming(task, { status, updatedAt })) return false;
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

  /** The matching local task, or null when the task, chatroom, or role does not match. */
  const findLocalTask = (input: {
    chatroomId: string;
    role: string;
    taskId: string;
  }): AssignedTask | null => getTaskForRole(input.chatroomId, input.role, input.taskId);

  /** Queues one projection draft in the durable outbox and returns the ordered fact. */
  const queueProjectionDraft = (draft: TaskProjectionDraft): TaskProjectionFact => {
    const journalId = storage.readProjectionJournalId();
    const sequence = storage.enqueueProjection(JSON.stringify(draft));
    return { ...draft, order: { journalId, sequence } };
  };

  const claimTaskLocally = (input: {
    chatroomId: string;
    role: string;
    taskId: string;
    occurredAt: number;
  }): LocalTaskClaimOutcome => {
    const task = findLocalTask(input);
    if (task === null) return { kind: 'missing' };
    if (task.status === 'completed') return { kind: 'terminal', updatedAt: task.updatedAt };
    if (task.status !== 'pending') return { kind: 'already-claimed' };
    // The claim revision must be newer than the row it replaces.
    const occurredAt = Math.max(input.occurredAt, task.updatedAt + 1);
    const assignedTo = task.assignedTo ?? input.role;
    storage.putTask({
      ...task,
      status: 'acknowledged',
      assignedTo,
      updatedAt: occurredAt,
    });
    const projection = queueProjectionDraft({
      machineId: task.agentConfig.machineId,
      taskId: task.taskId,
      status: 'acknowledged',
      occurredAt,
      assignedTo,
      acknowledgedAt: occurredAt,
    });
    return { kind: 'claimed', projection };
  };

  const startTaskLocally = (input: {
    chatroomId: string;
    role: string;
    taskId: string;
    occurredAt: number;
  }): LocalTaskStartOutcome => {
    const task = findLocalTask(input);
    if (task === null) return { kind: 'missing' };
    if (task.status === 'completed') return { kind: 'terminal', updatedAt: task.updatedAt };
    if (task.status === 'in_progress') return { kind: 'already-started' };
    // The start revision must be newer than the row it replaces.
    const occurredAt = Math.max(input.occurredAt, task.updatedAt + 1);
    const assignedTo = task.assignedTo ?? input.role;
    storage.putTask({
      ...task,
      status: 'in_progress',
      assignedTo,
      updatedAt: occurredAt,
    });
    const projection = queueProjectionDraft({
      machineId: task.agentConfig.machineId,
      taskId: task.taskId,
      status: 'in_progress',
      occurredAt,
      assignedTo,
      startedAt: occurredAt,
    });
    return { kind: 'started', projection };
  };

  const releaseTaskLocally = (input: {
    chatroomId: string;
    role: string;
    taskId: string;
    occurredAt: number;
  }): LocalTaskReleaseOutcome => {
    const task = findLocalTask(input);
    if (task === null) return { kind: 'missing' };
    if (task.status === 'completed') return { kind: 'terminal', updatedAt: task.updatedAt };
    if (task.status === 'pending') {
      return { kind: 'already-pending', updatedAt: task.updatedAt };
    }
    // The release revision must be newer than the row it replaces.
    const occurredAt = Math.max(input.occurredAt, task.updatedAt + 1);
    const assignedTo = task.assignedTo ?? input.role;
    storage.putTask({
      ...task,
      status: 'pending',
      assignedTo,
      updatedAt: occurredAt,
    });
    const projection = queueProjectionDraft({
      machineId: task.agentConfig.machineId,
      taskId: task.taskId,
      status: 'pending',
      occurredAt,
      assignedTo,
    });
    return { kind: 'released', updatedAt: occurredAt, projection };
  };

  const completeTaskLocally = (input: {
    chatroomId: string;
    role: string;
    taskId: string;
    occurredAt: number;
  }): LocalTaskCompletionOutcome => {
    const task = findLocalTask(input);
    if (task === null) return { kind: 'missing' };
    if (task.status === 'completed') {
      return { kind: 'already-completed', updatedAt: task.updatedAt };
    }
    // The completion revision must be newer than the row it replaces.
    const occurredAt = Math.max(input.occurredAt, task.updatedAt + 1);
    const assignedTo = task.assignedTo ?? input.role;
    storage.putTask({
      ...task,
      status: 'completed',
      assignedTo,
      updatedAt: occurredAt,
    });
    const projection = queueProjectionDraft({
      machineId: task.agentConfig.machineId,
      taskId: task.taskId,
      status: 'completed',
      occurredAt,
      assignedTo,
      completedAt: occurredAt,
    });
    return { kind: 'completed', updatedAt: occurredAt, projection };
  };

  const reassignTaskLocally = (input: {
    chatroomId: string;
    role: string;
    taskId: string;
    assignedTo: string;
    occurredAt: number;
  }): LocalTaskReassignmentOutcome => {
    const task = findLocalTask(input);
    if (task === null) return { kind: 'missing' };
    if (task.status === 'completed') return { kind: 'terminal', updatedAt: task.updatedAt };
    const targetRole = normalizeTaskRole(input.assignedTo);
    const storedRole = normalizeTaskRole(task.agentConfig.role);
    const alreadyAssigned =
      task.assignedTo !== undefined && normalizeTaskRole(task.assignedTo) === targetRole;
    if (task.status === 'pending' && alreadyAssigned && storedRole === targetRole) {
      return { kind: 'unchanged' };
    }
    // The reassignment revision must be newer than the row it replaces.
    const occurredAt = Math.max(input.occurredAt, task.updatedAt + 1);
    const nextTask: AssignedTask = {
      ...task,
      status: 'pending',
      assignedTo: targetRole,
      updatedAt: occurredAt,
      agentConfig: { ...task.agentConfig, role: targetRole },
    };
    // The store is keyed by task id, so the row moves to the new role in place.
    storage.putTask(nextTask);
    const projection = queueProjectionDraft({
      machineId: task.agentConfig.machineId,
      taskId: task.taskId,
      status: 'pending',
      occurredAt,
      assignedTo: targetRole,
    });
    return { kind: 'reassigned', updatedAt: occurredAt, projection };
  };

  const listPendingProjections = (): readonly TaskProjectionFact[] => {
    const rows = storage.listPendingProjections();
    if (rows.length === 0) return [];
    const journalId = storage.readProjectionJournalId();
    return rows.map((row) => parsePendingProjection(row, journalId));
  };

  const acknowledgeProjection = (order: TaskProjectionOrder): void => {
    if (order.journalId !== storage.readProjectionJournalId()) return;
    storage.deleteProjection(order.sequence);
  };

  /** Task ids whose projection fact is still waiting for a terminal backend result. */
  const pendingProjectionTaskIds = (): Set<string> =>
    new Set(listPendingProjections().map((fact) => fact.taskId));

  return {
    isInitialized: () => storage.readInitialized(),
    replace: (tasks) => {
      storage.clearTasks();
      for (const task of tasks) upsertOne(task);
      storage.writeInitialized();
    },
    clearStreamState: () => {
      const pending = pendingProjectionTaskIds();
      for (const task of storage.listTasks()) {
        if (!pending.has(task.taskId)) storage.deleteTask(task.taskId);
      }
    },
    getForRole: getTaskForRole,
    listForRole: listActiveTasksForRole,
    listAll: listActiveTasks,
    upsert: upsertOne,
    // fallow-ignore-next-line complexity
    reconcileStatuses: (tasks) => {
      const incomingIds = new Set(tasks.map((task) => task.taskId));
      for (const current of storage.listTasks()) {
        if (!isActiveLocalTaskStatus(current.status) || incomingIds.has(current.taskId)) continue;
        storage.deleteTask(current.taskId);
      }
      for (const task of tasks) {
        const current = storage.getTask(task.taskId);
        if (current === null) {
          storage.putTask(task);
          continue;
        }
        if (isStaleIncoming(current, task)) continue;
        storage.putTask(mergeIncomingRow(current, task));
      }
    },
    replaceRole: (chatroomId, role, tasks) => {
      const roleLower = normalizeTaskRole(role);
      const scoped = tasks.filter(
        (task) =>
          task.chatroomId === chatroomId && normalizeTaskRole(task.agentConfig.role) === roleLower
      );
      const keepIds = scoped.map((task) => task.taskId);
      for (const current of listTasksForRole(chatroomId, role)) {
        if (!isActiveLocalTaskStatus(current.status) || keepIds.includes(current.taskId)) continue;
        remove(chatroomId, role, current.taskId);
      }
      for (const task of scoped) upsertOne(task);
    },
    clearRole: (chatroomId, role) => {
      for (const task of listTasksForRole(chatroomId, role)) {
        remove(chatroomId, role, task.taskId);
      }
    },
    remove,
    pruneSyncedCompleted: () => {
      const pending = pendingProjectionTaskIds();
      let pruned = 0;
      for (const task of storage.listTasks()) {
        if (task.status !== 'completed' || pending.has(task.taskId)) continue;
        storage.deleteTask(task.taskId);
        pruned += 1;
      }
      return pruned;
    },
    markStatus,
    claimTaskLocally,
    startTaskLocally,
    releaseTaskLocally,
    completeTaskLocally,
    reassignTaskLocally,
    listPendingProjections,
    acknowledgeProjection,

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
  const attempts = new Map<string, TaskAttemptRecord>();
  const markers = new Map<string, TaskActiveMarker>();
  const projectionOutbox: PendingTaskProjectionRow[] = [];
  let projectionJournalId: string | undefined;
  let nextProjectionSequence = 0;
  let initialized = false;

  const markerKey = (chatroomId: string, role: string): string =>
    `${chatroomId}:${normalizeTaskRole(role)}`;

  return {
    listTasks: () => [...tasks.values()],
    getTask: (taskId) => tasks.get(taskId) ?? null,
    putTask: (task) => {
      tasks.set(task.taskId, task);
    },
    deleteTask: (taskId) => {
      tasks.delete(taskId);
    },
    clearTasks: () => {
      tasks.clear();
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
    readProjectionJournalId: () => {
      projectionJournalId ??= 'in-memory-projection-journal';
      return projectionJournalId;
    },
    enqueueProjection: (factJson) => {
      nextProjectionSequence += 1;
      projectionOutbox.push({ sequence: nextProjectionSequence, factJson });
      return nextProjectionSequence;
    },
    listPendingProjections: () => projectionOutbox.map((row) => ({ ...row })),
    deleteProjection: (sequence) => {
      const index = projectionOutbox.findIndex((row) => row.sequence === sequence);
      if (index >= 0) projectionOutbox.splice(index, 1);
    },
    close: () => undefined,
  };
}

/** In-memory task state repository; the default for tests and bare compositions. */
export function createInMemoryTaskStateRepository(): TaskStateRepository {
  return createTaskStateRepositoryFromStorage(createInMemoryTaskStateStorage());
}
