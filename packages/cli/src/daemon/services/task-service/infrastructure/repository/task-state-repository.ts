import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { assignedTaskRowSchema } from '@workspace/backend/src/domain/usecase/machine/assigned-task-contract.js';
import { z } from 'zod';

import { mapAssignedTask } from '../../../../../infrastructure/mappers/map-assigned-task-view.js';
import type { AssignedTask } from '../../../../domain/entities/assigned-task.js';
import type { UncoveredTurnLadderEntry } from '../../../../domain/entities/uncovered-turn-ladder.js';
import {
  createTaskStateRepositoryFromStorage,
  normalizeTaskRole,
  type PendingTaskProjectionRow,
  type TaskActiveMarker,
  type TaskAttemptRecord,
  type TaskStateRepository,
  type TaskStateStorage,
} from '../../../../infrastructure/inbox/task-state-repository.js';

/** Durable task state in `task-state.sqlite`, owned by the daemon task service. */
export function createTaskStateRepository(dbPath: string): TaskStateRepository {
  return createTaskStateRepositoryFromStorage(createSqliteTaskStateStorage(dbPath));
}

type TaskJsonRow = { task_json: string };
type TombstoneRow = { terminal_updated_at: number };
type AttemptRow = { failures: number; ladder_json: string | null; parked: number };
type AttemptKeyRow = { task_key: string };
type MarkerRow = {
  chatroom_id: string;
  role: string;
  task_id: string;
  started_at: number;
};
type MetaRow = { value: string };
type ProjectionRow = { sequence: number; fact_json: string };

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
  const parsed = assignedTaskRowSchema.safeParse(parseStoredJson(row.task_json, 'task_json'));
  if (!parsed.success) throw new Error('Invalid task state task_json');
  return mapAssignedTask(parsed.data);
}

function parseLadderEntry(json: string | null): UncoveredTurnLadderEntry | undefined {
  if (json === null) return undefined;
  const parsed = ladderEntrySchema.safeParse(parseStoredJson(json, 'ladder_json'));
  if (!parsed.success) throw new Error('Invalid task state ladder_json');
  return parsed.data;
}

/** One stored row that holds a status the active-only task table rejects. */
const storedTerminalRowSchema = z.object({
  status: z.enum(['completed', 'closed']),
  updatedAt: z.number(),
});

type StoredTerminalRow = { task_id: string; role: string; task_json: string };

/**
 * Repairs rows written before the active-only store guard. A stored terminal
 * row is deleted and its tombstone is raised to its stored revision. Other
 * invalid rows stay for the read path to reject.
 */
function repairStoredTerminalRows(db: DatabaseSync): void {
  const rows = db
    .prepare('SELECT task_id, role, task_json FROM task_state_tasks')
    .all() as StoredTerminalRow[];
  for (const row of rows) {
    let raw: unknown;
    try {
      raw = JSON.parse(row.task_json);
    } catch {
      continue;
    }
    const parsed = storedTerminalRowSchema.safeParse(raw);
    if (!parsed.success) continue;
    db.prepare('DELETE FROM task_state_tasks WHERE task_id = ? AND role = ?').run(
      row.task_id,
      row.role
    );
    db.prepare(
      `INSERT INTO task_state_tombstones (task_key, terminal_updated_at) VALUES (?, ?)
       ON CONFLICT(task_key) DO UPDATE SET
         terminal_updated_at = MAX(terminal_updated_at, excluded.terminal_updated_at)`
    ).run(`${row.task_id}:${normalizeTaskRole(row.role)}`, parsed.data.updatedAt);
  }
}

function createSqliteTaskStateStorage(dbPath: string): TaskStateStorage {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_state_tasks (
      task_id TEXT NOT NULL,
      role TEXT NOT NULL,
      chatroom_id TEXT NOT NULL,
      task_json TEXT NOT NULL,
      PRIMARY KEY (task_id, role)
    );
    CREATE INDEX IF NOT EXISTS task_state_tasks_by_chatroom_role
      ON task_state_tasks (chatroom_id, role);
    CREATE TABLE IF NOT EXISTS task_state_tombstones (
      task_key TEXT PRIMARY KEY,
      terminal_updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS task_state_attempts (
      task_key TEXT PRIMARY KEY,
      failures INTEGER NOT NULL,
      ladder_json TEXT,
      parked INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS task_state_markers (
      chatroom_id TEXT NOT NULL,
      role_key TEXT NOT NULL,
      role TEXT NOT NULL,
      task_id TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      PRIMARY KEY (chatroom_id, role_key)
    );
    CREATE TABLE IF NOT EXISTS task_state_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS task_state_projection_outbox (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      fact_json TEXT NOT NULL
    );
  `);
  repairStoredTerminalRows(db);
  let closed = false;

  const mapTask = parseTask;
  const mapAttempt = (row: AttemptRow): TaskAttemptRecord => ({
    failures: row.failures,
    ...(row.ladder_json === null ? {} : { ladder: parseLadderEntry(row.ladder_json) }),
    parked: row.parked === 1,
  });
  const mapMarker = (row: MarkerRow): TaskActiveMarker => ({
    chatroomId: row.chatroom_id,
    role: row.role,
    taskId: row.task_id,
    startedAt: row.started_at,
  });

  return {
    listTasks: () =>
      (
        db.prepare('SELECT task_json FROM task_state_tasks ORDER BY rowid').all() as TaskJsonRow[]
      ).map(mapTask),
    listTasksForRole: (chatroomId, role) =>
      (
        db
          .prepare(
            `SELECT task_json FROM task_state_tasks
             WHERE chatroom_id = ? AND role = ?
             ORDER BY rowid`
          )
          .all(chatroomId, normalizeTaskRole(role)) as TaskJsonRow[]
      ).map(mapTask),
    getTask: (taskId, role) => {
      const row = db
        .prepare('SELECT task_json FROM task_state_tasks WHERE task_id = ? AND role = ?')
        .get(taskId, normalizeTaskRole(role)) as TaskJsonRow | undefined;
      return row ? mapTask(row) : null;
    },
    putTask: (task) => {
      db.prepare(
        `INSERT INTO task_state_tasks (task_id, role, chatroom_id, task_json)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(task_id, role) DO UPDATE SET
           chatroom_id = excluded.chatroom_id,
           task_json = excluded.task_json`
      ).run(
        task.taskId,
        normalizeTaskRole(task.agentConfig.role),
        task.chatroomId,
        JSON.stringify(task)
      );
    },
    deleteTask: (taskId, role) => {
      db.prepare('DELETE FROM task_state_tasks WHERE task_id = ? AND role = ?').run(
        taskId,
        normalizeTaskRole(role)
      );
    },
    clearTasks: () => {
      db.exec('DELETE FROM task_state_tasks');
    },
    clearTombstones: () => {
      db.exec('DELETE FROM task_state_tombstones');
    },
    readTombstone: (taskKey) => {
      const row = db
        .prepare('SELECT terminal_updated_at FROM task_state_tombstones WHERE task_key = ?')
        .get(taskKey) as TombstoneRow | undefined;
      return row?.terminal_updated_at;
    },
    writeTombstone: (taskKey, updatedAt) => {
      db.prepare(
        `INSERT INTO task_state_tombstones (task_key, terminal_updated_at)
         VALUES (?, ?)
         ON CONFLICT(task_key) DO UPDATE SET
           terminal_updated_at = excluded.terminal_updated_at`
      ).run(taskKey, updatedAt);
    },
    readAttempt: (taskKey) => {
      const row = db
        .prepare('SELECT failures, ladder_json, parked FROM task_state_attempts WHERE task_key = ?')
        .get(taskKey) as AttemptRow | undefined;
      return row ? mapAttempt(row) : undefined;
    },
    writeAttempt: (taskKey, record) => {
      db.prepare(
        `INSERT INTO task_state_attempts (task_key, failures, ladder_json, parked)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(task_key) DO UPDATE SET
           failures = excluded.failures,
           ladder_json = excluded.ladder_json,
           parked = excluded.parked`
      ).run(
        taskKey,
        record.failures,
        record.ladder === undefined ? null : JSON.stringify(record.ladder),
        record.parked ? 1 : 0
      );
    },
    deleteAttempt: (taskKey) => {
      db.prepare('DELETE FROM task_state_attempts WHERE task_key = ?').run(taskKey);
    },
    listAttemptKeys: () =>
      (
        db
          .prepare('SELECT task_key FROM task_state_attempts ORDER BY rowid')
          .all() as AttemptKeyRow[]
      ).map((row) => row.task_key),
    readMarker: (chatroomId, role) => {
      const row = db
        .prepare(
          `SELECT chatroom_id, role, task_id, started_at FROM task_state_markers
           WHERE chatroom_id = ? AND role_key = ?`
        )
        .get(chatroomId, normalizeTaskRole(role)) as MarkerRow | undefined;
      return row ? mapMarker(row) : undefined;
    },
    writeMarker: (marker) => {
      db.prepare(
        `INSERT INTO task_state_markers (chatroom_id, role_key, role, task_id, started_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(chatroom_id, role_key) DO UPDATE SET
           role = excluded.role,
           task_id = excluded.task_id,
           started_at = excluded.started_at`
      ).run(
        marker.chatroomId,
        normalizeTaskRole(marker.role),
        marker.role,
        marker.taskId,
        marker.startedAt
      );
    },
    deleteMarker: (chatroomId, role) =>
      db
        .prepare('DELETE FROM task_state_markers WHERE chatroom_id = ? AND role_key = ?')
        .run(chatroomId, normalizeTaskRole(role)).changes > 0,
    clearMarkers: () => Number(db.prepare('DELETE FROM task_state_markers').run().changes),
    readInitialized: () => {
      const row = db
        .prepare("SELECT value FROM task_state_meta WHERE key = 'initialized'")
        .get() as MetaRow | undefined;
      return row?.value === '1';
    },
    writeInitialized: () => {
      db.prepare(
        `INSERT INTO task_state_meta (key, value) VALUES ('initialized', '1')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      ).run();
    },
    readProjectionJournalId: () => {
      const row = db
        .prepare("SELECT value FROM task_state_meta WHERE key = 'projection_journal_id'")
        .get() as MetaRow | undefined;
      if (row) return row.value;
      const journalId = randomUUID();
      db.prepare(
        `INSERT OR IGNORE INTO task_state_meta (key, value) VALUES ('projection_journal_id', ?)`
      ).run(journalId);
      return (
        db
          .prepare("SELECT value FROM task_state_meta WHERE key = 'projection_journal_id'")
          .get() as MetaRow
      ).value;
    },
    enqueueProjection: (factJson) =>
      Number(
        (
          db
            .prepare(
              'INSERT INTO task_state_projection_outbox (fact_json) VALUES (?) RETURNING sequence'
            )
            .get(factJson) as { sequence: number }
        ).sequence
      ),
    listPendingProjections: (): PendingTaskProjectionRow[] =>
      (
        db
          .prepare('SELECT sequence, fact_json FROM task_state_projection_outbox ORDER BY sequence')
          .all() as ProjectionRow[]
      ).map((row) => ({ sequence: row.sequence, factJson: row.fact_json })),
    deleteProjection: (sequence) => {
      db.prepare('DELETE FROM task_state_projection_outbox WHERE sequence = ?').run(sequence);
    },
    close: () => {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}
