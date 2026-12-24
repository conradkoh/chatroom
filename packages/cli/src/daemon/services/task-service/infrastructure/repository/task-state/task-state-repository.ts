import { randomUUID } from 'node:crypto';

import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { assignedTaskRowSchema } from '@workspace/backend/src/domain/usecase/machine/assigned-task-contract.js';

import { mapAssignedTask } from '../../../../../../infrastructure/mappers/map-assigned-task-view.js';
import type { AssignedTask } from '../../../../../domain/entities/assigned-task.js';
import type { UncoveredTurnLadderEntry } from '../../../../../domain/entities/uncovered-turn-ladder.js';
import {
  createTaskStateRepositoryFromStorage,
  normalizeTaskRole,
  type PendingTaskProjectionRow,
  type TaskActiveMarker,
  type TaskAttemptRecord,
  type TaskStateRepository,
  type TaskStateStorage,
} from '../../../../../infrastructure/inbox/task-state-repository.js';
import type { SqliteConnection } from '../../../../../infrastructure/repository/sqlite/drizzle-client.js';
import { openTaskStateDatabase } from './open-database.js';
import {
  taskStateAttempts,
  taskStateMarkers,
  taskStateMeta,
  taskStateProjectionOutbox,
  taskStateTasks,
  taskStateTombstones,
} from './schema.js';

/** Durable task state in `task-state.sqlite`, owned by the daemon task service. */
export function createTaskStateRepository(dbPath: string): TaskStateRepository {
  return createTaskStateRepositoryFromStorage(createSqliteTaskStateStorage(dbPath));
}

type TaskJsonRow = { taskJson: string };

const ladderEntrySchema: z.ZodType<UncoveredTurnLadderEntry> = z.object({
  nudgedSessionKey: z.string().optional(),
  sessionRestarts: z.number().int().nonnegative(),
});

function parseStoredJson(json: string, field: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    throw new Error(`Invalid task state ${field}`);
  }
}

/** Parses one stored task row through the canonical task contract. */
function parseTask(row: TaskJsonRow): AssignedTask {
  const parsed = assignedTaskRowSchema.safeParse(parseStoredJson(row.taskJson, 'task_json'));
  if (!parsed.success) throw new Error('Invalid task state task_json');
  return mapAssignedTask(parsed.data);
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
    listTasksForRole: (chatroomId, role) =>
      db
        .select({ taskJson: taskStateTasks.taskJson })
        .from(taskStateTasks)
        .where(
          and(
            eq(taskStateTasks.chatroomId, chatroomId),
            eq(taskStateTasks.role, normalizeTaskRole(role))
          )
        )
        .orderBy(sql`rowid`)
        .all()
        .map(parseTask),
    getTask: (taskId, role) => {
      const row = db
        .select({ taskJson: taskStateTasks.taskJson })
        .from(taskStateTasks)
        .where(
          and(
            eq(taskStateTasks.taskId, taskId),
            eq(taskStateTasks.role, normalizeTaskRole(role))
          )
        )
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
          target: [taskStateTasks.taskId, taskStateTasks.role],
          set: { chatroomId: task.chatroomId, taskJson: JSON.stringify(task) },
        })
        .run();
    },
    deleteTask: (taskId, role) => {
      db.delete(taskStateTasks)
        .where(
          and(
            eq(taskStateTasks.taskId, taskId),
            eq(taskStateTasks.role, normalizeTaskRole(role))
          )
        )
        .run();
    },
    clearTasks: () => {
      db.delete(taskStateTasks).run();
    },
    clearTombstones: () => {
      db.delete(taskStateTombstones).run();
    },
    readTombstone: (taskKey) => {
      const row = db
        .select({ terminalUpdatedAt: taskStateTombstones.terminalUpdatedAt })
        .from(taskStateTombstones)
        .where(eq(taskStateTombstones.taskKey, taskKey))
        .get();
      return row?.terminalUpdatedAt;
    },
    writeTombstone: (taskKey, updatedAt) => {
      db.insert(taskStateTombstones)
        .values({ taskKey, terminalUpdatedAt: updatedAt })
        .onConflictDoUpdate({
          target: taskStateTombstones.taskKey,
          set: { terminalUpdatedAt: updatedAt },
        })
        .run();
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
      db.insert(taskStateAttempts)
        .values({
          taskKey,
          failures: record.failures,
          ladderJson: record.ladder === undefined ? null : JSON.stringify(record.ladder),
          parked: record.parked ? 1 : 0,
        })
        .onConflictDoUpdate({
          target: taskStateAttempts.taskKey,
          set: {
            failures: record.failures,
            ladderJson: record.ladder === undefined ? null : JSON.stringify(record.ladder),
            parked: record.parked ? 1 : 0,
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
    readProjectionJournalId: () => {
      const row = db
        .select({ value: taskStateMeta.value })
        .from(taskStateMeta)
        .where(eq(taskStateMeta.key, 'projection_journal_id'))
        .get();
      if (row) return row.value;
      const journalId = randomUUID();
      db.insert(taskStateMeta)
        .values({ key: 'projection_journal_id', value: journalId })
        .onConflictDoNothing()
        .run();
      const stored = db
        .select({ value: taskStateMeta.value })
        .from(taskStateMeta)
        .where(eq(taskStateMeta.key, 'projection_journal_id'))
        .get();
      if (!stored) throw new Error('Missing projection_journal_id in task_state_meta');
      return stored.value;
    },
    enqueueProjection: (factJson) => {
      const row = db
        .insert(taskStateProjectionOutbox)
        .values({ factJson })
        .returning({ sequence: taskStateProjectionOutbox.sequence })
        .get();
      return Number(row.sequence);
    },
    listPendingProjections: (): PendingTaskProjectionRow[] =>
      db
        .select({
          sequence: taskStateProjectionOutbox.sequence,
          factJson: taskStateProjectionOutbox.factJson,
        })
        .from(taskStateProjectionOutbox)
        .orderBy(asc(taskStateProjectionOutbox.sequence))
        .all()
        .map((row) => ({ sequence: row.sequence, factJson: row.factJson })),
    deleteProjection: (sequence) => {
      db.delete(taskStateProjectionOutbox)
        .where(eq(taskStateProjectionOutbox.sequence, sequence))
        .run();
    },
    close: () => {
      if (closed) return;
      closed = true;
      connection.close();
    },
  };
}
