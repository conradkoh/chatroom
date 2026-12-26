import {
  assignedTaskAgentConfigSchema,
  assignedTaskAssigneeSchema,
  assignedTaskParticipantSchema,
} from '@workspace/backend/src/domain/usecase/machine/assigned-task-contract.js';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { openTaskStateDatabase } from './open-database.js';
import {
  taskStateAttempts,
  taskStateMarkers,
  taskStateMeta,
  taskStateSyncOutbox,
  taskStateTasks,
} from './schema.js';
import { TASK_STATUSES, type AssignedTask } from '../../../../../domain/entities/assigned-task.js';
import type { UncoveredTurnLadderEntry } from '../../../../../domain/entities/uncovered-turn-ladder.js';
import {
  createTaskStateRepositoryFromStorage,
  normalizeTaskRole,
  type PendingSyncRow,
  type TaskActiveMarker,
  type TaskAttemptRecord,
  type TaskStateRepository,
  type TaskStateStorage,
} from '../../../../../infrastructure/inbox/task-state-repository.js';
import type { SqliteConnection } from '../../../../../infrastructure/repository/sqlite/drizzle-client.js';

/** Durable task state in `task-state.sqlite`, owned by the daemon task service. */
export function createTaskStateRepository(dbPath: string): TaskStateRepository {
  return createTaskStateRepositoryFromStorage(createSqliteTaskStateStorage(dbPath));
}

type TaskJsonRow = { taskJson: string };

const ladderEntrySchema: z.ZodType<UncoveredTurnLadderEntry> = z.object({
  nudgedSessionKey: z.string().optional(),
  sessionRestarts: z.number().int().nonnegative(),
});

/**
 * Local stored task row: the wire task contract plus the local `completed`
 * status a kept row holds until its sync confirms and it is pruned. The
 * transform return type keeps the schema and `AssignedTask` fields aligned.
 */
const storedTaskRowSchema = z
  .object({
    taskId: z.string().min(1),
    chatroomId: z.string().min(1),
    status: z.enum(TASK_STATUSES),
    assignedTo: z.string().optional(),
    updatedAt: z.number(),
    createdAt: z.number(),
    agentConfig: assignedTaskAgentConfigSchema,
    participant: assignedTaskParticipantSchema.optional(),
    requestsNativeColdSession: z.boolean().optional(),
    assignee: assignedTaskAssigneeSchema.optional(),
    acknowledgedAt: z.number().optional(),
    startedAt: z.number().optional(),
    completedAt: z.number().optional(),
  })
  .transform((task): AssignedTask => ({ ...task, assignedTo: task.assignedTo }));

function parseStoredJson(json: string, field: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    throw new Error(`Invalid task state ${field}`);
  }
}

/** Parses one stored task row, including a kept `completed` row. */
function parseTask(row: TaskJsonRow): AssignedTask {
  const parsed = storedTaskRowSchema.safeParse(parseStoredJson(row.taskJson, 'task_json'));
  if (!parsed.success) throw new Error('Invalid task state task_json');
  return parsed.data;
}

function parseLadderEntry(json: string | null): UncoveredTurnLadderEntry | undefined {
  if (json === null) return undefined;
  const parsed = ladderEntrySchema.safeParse(parseStoredJson(json, 'ladder_json'));
  if (!parsed.success) throw new Error('Invalid task state ladder_json');
  return parsed.data;
}

function createSqliteTaskStateStorage(dbPath: string): TaskStateStorage {
  const connection: SqliteConnection = openTaskStateDatabase(dbPath);
  const { db } = connection;
  let closed = false;

  const mapAttempt = (row: {
    failures: number;
    ladderJson: string | null;
    parked: number;
  }): TaskAttemptRecord => ({
    failures: row.failures,
    ...(row.ladderJson === null ? {} : { ladder: parseLadderEntry(row.ladderJson) }),
    parked: row.parked === 1,
  });
  const mapMarker = (row: {
    chatroomId: string;
    role: string;
    taskId: string;
    startedAt: number;
  }): TaskActiveMarker => ({
    chatroomId: row.chatroomId,
    role: row.role,
    taskId: row.taskId,
    startedAt: row.startedAt,
  });

  return {
    listTasks: () =>
      db
        .select({ taskJson: taskStateTasks.taskJson })
        .from(taskStateTasks)
        .orderBy(sql`rowid`)
        .all()
        .map(parseTask),
    getTask: (taskId) => {
      const row = db
        .select({ taskJson: taskStateTasks.taskJson })
        .from(taskStateTasks)
        .where(eq(taskStateTasks.taskId, taskId))
        .get();
      return row ? parseTask(row) : null;
    },
    putTask: (task) => {
      const role = normalizeTaskRole(task.agentConfig.role);
      db.insert(taskStateTasks)
        .values({
          taskId: task.taskId,
          role,
          chatroomId: task.chatroomId,
          taskJson: JSON.stringify(task),
        })
        .onConflictDoUpdate({
          target: taskStateTasks.taskId,
          set: { role, chatroomId: task.chatroomId, taskJson: JSON.stringify(task) },
        })
        .run();
    },
    deleteTask: (taskId) => {
      db.delete(taskStateTasks).where(eq(taskStateTasks.taskId, taskId)).run();
    },
    clearTasks: () => {
      db.delete(taskStateTasks).run();
    },
    readAttempt: (taskKey) => {
      const row = db
        .select({
          failures: taskStateAttempts.failures,
          ladderJson: taskStateAttempts.ladderJson,
          parked: taskStateAttempts.parked,
        })
        .from(taskStateAttempts)
        .where(eq(taskStateAttempts.taskKey, taskKey))
        .get();
      return row ? mapAttempt(row) : undefined;
    },
    writeAttempt: (taskKey, record) => {
      const ladderJson = record.ladder === undefined ? null : JSON.stringify(record.ladder);
      const parked = record.parked ? 1 : 0;
      db.insert(taskStateAttempts)
        .values({
          taskKey,
          failures: record.failures,
          ladderJson,
          parked,
        })
        .onConflictDoUpdate({
          target: taskStateAttempts.taskKey,
          set: {
            failures: record.failures,
            ladderJson,
            parked,
          },
        })
        .run();
    },
    deleteAttempt: (taskKey) => {
      db.delete(taskStateAttempts).where(eq(taskStateAttempts.taskKey, taskKey)).run();
    },
    listAttemptKeys: () =>
      db
        .select({ taskKey: taskStateAttempts.taskKey })
        .from(taskStateAttempts)
        .orderBy(sql`rowid`)
        .all()
        .map((row) => row.taskKey),
    readMarker: (chatroomId, role) => {
      const row = db
        .select({
          chatroomId: taskStateMarkers.chatroomId,
          role: taskStateMarkers.role,
          taskId: taskStateMarkers.taskId,
          startedAt: taskStateMarkers.startedAt,
        })
        .from(taskStateMarkers)
        .where(
          and(
            eq(taskStateMarkers.chatroomId, chatroomId),
            eq(taskStateMarkers.roleKey, normalizeTaskRole(role))
          )
        )
        .get();
      return row ? mapMarker(row) : undefined;
    },
    writeMarker: (marker) => {
      db.insert(taskStateMarkers)
        .values({
          chatroomId: marker.chatroomId,
          roleKey: normalizeTaskRole(marker.role),
          role: marker.role,
          taskId: marker.taskId,
          startedAt: marker.startedAt,
        })
        .onConflictDoUpdate({
          target: [taskStateMarkers.chatroomId, taskStateMarkers.roleKey],
          set: { role: marker.role, taskId: marker.taskId, startedAt: marker.startedAt },
        })
        .run();
    },
    deleteMarker: (chatroomId, role) =>
      Number(
        db
          .delete(taskStateMarkers)
          .where(
            and(
              eq(taskStateMarkers.chatroomId, chatroomId),
              eq(taskStateMarkers.roleKey, normalizeTaskRole(role))
            )
          )
          .run().changes
      ) > 0,
    clearMarkers: () => Number(db.delete(taskStateMarkers).run().changes),
    readInitialized: () => {
      const row = db
        .select({ value: taskStateMeta.value })
        .from(taskStateMeta)
        .where(eq(taskStateMeta.key, 'initialized'))
        .get();
      return row?.value === '1';
    },
    writeInitialized: () => {
      db.insert(taskStateMeta)
        .values({ key: 'initialized', value: '1' })
        .onConflictDoUpdate({ target: taskStateMeta.key, set: { value: '1' } })
        .run();
    },
    markPendingSync: (taskId, revision) => {
      db.insert(taskStateSyncOutbox)
        .values({ taskId, revision })
        .onConflictDoUpdate({
          target: taskStateSyncOutbox.taskId,
          set: { revision },
        })
        .run();
    },
    listPendingSync: (): PendingSyncRow[] =>
      db
        .select({
          taskId: taskStateSyncOutbox.taskId,
          revision: taskStateSyncOutbox.revision,
        })
        .from(taskStateSyncOutbox)
        .orderBy(sql`rowid`)
        .all(),
    deletePendingSync: (taskId, revision) => {
      if (revision === undefined) {
        db.delete(taskStateSyncOutbox).where(eq(taskStateSyncOutbox.taskId, taskId)).run();
        return;
      }
      db.delete(taskStateSyncOutbox)
        .where(
          and(eq(taskStateSyncOutbox.taskId, taskId), eq(taskStateSyncOutbox.revision, revision))
        )
        .run();
    },
    close: () => {
      if (closed) return;
      closed = true;
      connection.close();
    },
  };
}
