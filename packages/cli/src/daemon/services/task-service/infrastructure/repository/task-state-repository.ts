import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  assignedTaskAgentConfigSchema,
  assignedTaskAssigneeSchema,
  assignedTaskParticipantSchema,
} from '@workspace/backend/src/domain/usecase/machine/assigned-task-contract.js';
import { z } from 'zod';

import { TASK_STATUSES, type AssignedTask } from '../../../../domain/entities/assigned-task.js';
import type { UncoveredTurnLadderEntry } from '../../../../domain/entities/uncovered-turn-ladder.js';
import {
  createTaskStateRepositoryFromStorage,
  normalizeTaskRole,
  type PendingSyncRow,
  type TaskActiveMarker,
  type TaskAttemptRecord,
  type TaskStateRepository,
  type TaskStateStorage,
} from '../../../../infrastructure/inbox/task-state-repository.js';

/** Local task-state SQLite schema version stored in `task_state_meta`. */
const SCHEMA_VERSION = 3;

/** Durable task state in `task-state.sqlite`, owned by the daemon task service. */
export function createTaskStateRepository(dbPath: string): TaskStateRepository {
  return createTaskStateRepositoryFromStorage(createSqliteTaskStateStorage(dbPath));
}

type TaskJsonRow = { task_json: string };
type AttemptRow = { failures: number; ladder_json: string | null; parked: number };
type AttemptKeyRow = { task_key: string };
type MarkerRow = {
  chatroom_id: string;
  role: string;
  task_id: string;
  started_at: number;
};
type MetaRow = { value: string };
type SyncRow = { task_id: string; revision: number };
type LegacyProjectionRow = { fact_json: string };
type TaskTableRow = { task_id: string; role: string; chatroom_id: string; task_json: string };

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

/** Header fields a version 1 row must carry to survive the v2 migration. */
const storedTaskHeaderSchema = z.object({
  status: z.enum(TASK_STATUSES),
  updatedAt: z.number(),
});

function parseStoredJson(json: string, field: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    throw new Error(`Invalid task state ${field}`);
  }
}

/** Parses one stored task row, including a kept `completed` row. */
function parseTask(row: TaskJsonRow): AssignedTask {
  const parsed = storedTaskRowSchema.safeParse(parseStoredJson(row.task_json, 'task_json'));
  if (!parsed.success) throw new Error('Invalid task state task_json');
  return parsed.data;
}

function parseLadderEntry(json: string | null): UncoveredTurnLadderEntry | undefined {
  if (json === null) return undefined;
  const parsed = ladderEntrySchema.safeParse(parseStoredJson(json, 'ladder_json'));
  if (!parsed.success) throw new Error('Invalid task state ladder_json');
  return parsed.data;
}

/** Revision of a stored row, or null when its status is not a local TaskStatus. */
function parseStoredTaskRevision(taskJson: string): number | null {
  let raw: unknown;
  try {
    raw = JSON.parse(taskJson);
  } catch {
    return null;
  }
  const parsed = storedTaskHeaderSchema.safeParse(raw);
  return parsed.success ? parsed.data.updatedAt : null;
}

function readSchemaVersion(db: DatabaseSync): number | undefined {
  const row = db.prepare("SELECT value FROM task_state_meta WHERE key = 'schema_version'").get() as
    MetaRow | undefined;
  if (row === undefined) return undefined;
  const version = Number(row.value);
  return Number.isInteger(version) ? version : undefined;
}

function writeSchemaVersion(db: DatabaseSync, version: number): void {
  db.prepare(
    `INSERT INTO task_state_meta (key, value) VALUES ('schema_version', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(String(version));
}

function hasTable(db: DatabaseSync, name: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) as { name: string } | undefined;
  return row !== undefined;
}

function hasTaskTable(db: DatabaseSync): boolean {
  return hasTable(db, 'task_state_tasks');
}

/**
 * Rebuilds the version 1 task table as version 2: keyed by task id alone, the
 * latest revision per task kept, legacy `closed` rows dropped, tombstones
 * dropped. Runs in one transaction and records `schema_version = 2`.
 */
function migrateTaskStateV1ToV2(db: DatabaseSync): void {
  const rows = db
    .prepare('SELECT task_id, role, chatroom_id, task_json FROM task_state_tasks ORDER BY rowid')
    .all() as TaskTableRow[];
  const latestByTaskId = new Map<string, { row: TaskTableRow; updatedAt: number }>();
  for (const row of rows) {
    const updatedAt = parseStoredTaskRevision(row.task_json);
    if (updatedAt === null) continue;
    const current = latestByTaskId.get(row.task_id);
    if (current === undefined || updatedAt >= current.updatedAt) {
      latestByTaskId.set(row.task_id, { row, updatedAt });
    }
  }
  db.exec('BEGIN');
  try {
    db.exec(`
      DROP TABLE IF EXISTS task_state_tasks_v2;
      CREATE TABLE task_state_tasks_v2 (
        task_id TEXT PRIMARY KEY,
        chatroom_id TEXT NOT NULL,
        role TEXT NOT NULL,
        task_json TEXT NOT NULL
      );
    `);
    const insert = db.prepare(
      'INSERT INTO task_state_tasks_v2 (task_id, chatroom_id, role, task_json) VALUES (?, ?, ?, ?)'
    );
    for (const { row } of latestByTaskId.values()) {
      insert.run(row.task_id, row.chatroom_id, row.role, row.task_json);
    }
    db.exec('DROP TABLE task_state_tasks;');
    db.exec('ALTER TABLE task_state_tasks_v2 RENAME TO task_state_tasks;');
    db.exec(`
      CREATE INDEX IF NOT EXISTS task_state_tasks_by_chatroom_role
        ON task_state_tasks (chatroom_id, role);
      DROP TABLE IF EXISTS task_state_tombstones;
    `);
    writeSchemaVersion(db, 2);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Task ids named by the version 2 pending ordered outbox rows. */
function readLegacyPendingTaskIds(db: DatabaseSync): readonly string[] {
  if (!hasTable(db, 'task_state_projection_outbox')) return [];
  const rows = db
    .prepare('SELECT fact_json FROM task_state_projection_outbox ORDER BY sequence')
    .all() as LegacyProjectionRow[];
  const taskIds = new Set<string>();
  for (const row of rows) {
    let raw: unknown;
    try {
      raw = JSON.parse(row.fact_json);
    } catch {
      continue;
    }
    const taskId = (raw as { taskId?: unknown } | null)?.taskId;
    if (typeof taskId === 'string' && taskId.length > 0) taskIds.add(taskId);
  }
  return [...taskIds];
}

/**
 * Replaces the version 2 ordered projection outbox with the version 3 dirty
 * sync set. Every task with a pending outbox row and a stored task row gets
 * one dirty row at the local row's revision; the legacy outbox and journal
 * marker are dropped. Runs in one transaction and records `schema_version = 3`.
 */
function migrateTaskStateV2ToV3(db: DatabaseSync): void {
  const pendingTaskIds = readLegacyPendingTaskIds(db);
  db.exec('BEGIN');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS task_state_sync_outbox (
        task_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL
      );
    `);
    const selectTask = db.prepare('SELECT task_json FROM task_state_tasks WHERE task_id = ?');
    const insertSync = db.prepare(
      `INSERT INTO task_state_sync_outbox (task_id, revision) VALUES (?, ?)
       ON CONFLICT(task_id) DO UPDATE SET revision = excluded.revision`
    );
    for (const taskId of pendingTaskIds) {
      const row = selectTask.get(taskId) as TaskJsonRow | undefined;
      if (row === undefined) continue;
      const revision = parseStoredTaskRevision(row.task_json);
      if (revision === null) continue;
      insertSync.run(taskId, revision);
    }
    db.exec('DROP TABLE IF EXISTS task_state_projection_outbox;');
    db.prepare("DELETE FROM task_state_meta WHERE key = 'projection_journal_id'").run();
    writeSchemaVersion(db, SCHEMA_VERSION);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Creates every current table and index that is absent. */
function createCurrentSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_state_tasks (
      task_id TEXT PRIMARY KEY,
      chatroom_id TEXT NOT NULL,
      role TEXT NOT NULL,
      task_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS task_state_tasks_by_chatroom_role
      ON task_state_tasks (chatroom_id, role);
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
    CREATE TABLE IF NOT EXISTS task_state_sync_outbox (
      task_id TEXT PRIMARY KEY,
      revision INTEGER NOT NULL
    );
  `);
}

function createSqliteTaskStateStorage(dbPath: string): TaskStateStorage {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_state_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
  let schemaVersion = readSchemaVersion(db);
  if (hasTaskTable(db)) {
    if (schemaVersion === undefined || schemaVersion < 2) {
      migrateTaskStateV1ToV2(db);
      schemaVersion = 2;
    }
    if (schemaVersion === undefined || schemaVersion < 3) {
      migrateTaskStateV2ToV3(db);
      schemaVersion = 3;
    }
  }
  if (schemaVersion === undefined || schemaVersion < SCHEMA_VERSION) {
    writeSchemaVersion(db, SCHEMA_VERSION);
  }
  createCurrentSchema(db);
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
    getTask: (taskId) => {
      const row = db
        .prepare('SELECT task_json FROM task_state_tasks WHERE task_id = ?')
        .get(taskId) as TaskJsonRow | undefined;
      return row ? mapTask(row) : null;
    },
    putTask: (task) => {
      db.prepare(
        `INSERT INTO task_state_tasks (task_id, role, chatroom_id, task_json)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(task_id) DO UPDATE SET
           role = excluded.role,
           chatroom_id = excluded.chatroom_id,
           task_json = excluded.task_json`
      ).run(
        task.taskId,
        normalizeTaskRole(task.agentConfig.role),
        task.chatroomId,
        JSON.stringify(task)
      );
    },
    deleteTask: (taskId) => {
      db.prepare('DELETE FROM task_state_tasks WHERE task_id = ?').run(taskId);
    },
    clearTasks: () => {
      db.exec('DELETE FROM task_state_tasks');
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
    markPendingSync: (taskId, revision) => {
      db.prepare(
        `INSERT INTO task_state_sync_outbox (task_id, revision) VALUES (?, ?)
         ON CONFLICT(task_id) DO UPDATE SET revision = excluded.revision`
      ).run(taskId, revision);
    },
    listPendingSync: (): PendingSyncRow[] =>
      (
        db
          .prepare('SELECT task_id, revision FROM task_state_sync_outbox ORDER BY rowid')
          .all() as SyncRow[]
      ).map((row) => ({ taskId: row.task_id, revision: row.revision })),
    deletePendingSync: (taskId, revision) => {
      if (revision === undefined) {
        db.prepare('DELETE FROM task_state_sync_outbox WHERE task_id = ?').run(taskId);
        return;
      }
      db.prepare('DELETE FROM task_state_sync_outbox WHERE task_id = ? AND revision = ?').run(
        taskId,
        revision
      );
    },
    close: () => {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}
