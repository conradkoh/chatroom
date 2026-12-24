import { asc, eq, sql } from 'drizzle-orm';
import type { NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite';
import { z } from 'zod';

import {
  TASK_STATE_DROP_LEGACY_OUTBOX_MIGRATION,
  TASK_STATE_META_DDL,
  TASK_STATE_MIGRATIONS,
  TASK_STATE_SYNC_OUTBOX_DDL,
  TASK_STATE_V1_TO_V2_FINISH_MIGRATIONS,
  TASK_STATE_V1_TO_V2_PREPARE_MIGRATIONS,
  taskStateLegacyProjectionOutbox,
  taskStateMeta,
  taskStateSyncOutbox,
  taskStateTasks,
} from './schema.js';
import { TASK_STATUSES } from '../../../../../domain/entities/assigned-task.js';
import type { SqliteConnection } from '../../../../../infrastructure/repository/sqlite/drizzle-client.js';
import { openSqliteConnection } from '../../../../../infrastructure/repository/sqlite/open-sqlite-connection.js';

/** Local task-state SQLite schema version stored in `task_state_meta`. */
const SCHEMA_VERSION = 3;

/** Header fields a stored task row must carry to survive a migration. */
const storedTaskHeaderSchema = z.object({
  status: z.enum(TASK_STATUSES),
  updatedAt: z.number(),
});

/** Task id field the version 2 to version 3 migration reads from a pending fact. */
const legacyProjectionFactSchema = z.object({ taskId: z.string().min(1) });

/** Stored `schema_version` text: a non-negative integer. */
const schemaVersionSchema = z
  .string()
  .regex(/^\d+$/)
  .transform((value) => Number(value));

/** Parsed JSON text, or undefined when the text is not valid JSON. */
function parseJson(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

/** Revision of a stored row, or null when its status is not a local TaskStatus. */
function parseStoredTaskRevision(taskJson: string): number | null {
  const parsed = storedTaskHeaderSchema.safeParse(parseJson(taskJson));
  return parsed.success ? parsed.data.updatedAt : null;
}

function readSchemaVersion(db: NodeSQLiteDatabase): number | undefined {
  const row = db
    .select({ value: taskStateMeta.value })
    .from(taskStateMeta)
    .where(eq(taskStateMeta.key, 'schema_version'))
    .get();
  if (row === undefined) return undefined;
  const parsed = schemaVersionSchema.safeParse(row.value);
  return parsed.success ? parsed.data : undefined;
}

function writeSchemaVersion(db: NodeSQLiteDatabase, version: number): void {
  db.insert(taskStateMeta)
    .values({ key: 'schema_version', value: String(version) })
    .onConflictDoUpdate({ target: taskStateMeta.key, set: { value: String(version) } })
    .run();
}

function hasTable(db: NodeSQLiteDatabase, name: string): boolean {
  return (
    db.get<{ name: string }>(
      sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${name}`
    ) !== undefined
  );
}

function hasTaskTable(db: NodeSQLiteDatabase): boolean {
  return hasTable(db, 'task_state_tasks');
}

/**
 * Rebuilds the version 1 task table as version 2: keyed by task id alone, the
 * latest revision per task kept, legacy `closed` rows dropped, tombstones
 * dropped. Runs in one transaction and records `schema_version = 2`.
 */
function migrateTaskStateV1ToV2(db: NodeSQLiteDatabase): void {
  const rows = db
    .select({
      taskId: taskStateTasks.taskId,
      role: taskStateTasks.role,
      chatroomId: taskStateTasks.chatroomId,
      taskJson: taskStateTasks.taskJson,
    })
    .from(taskStateTasks)
    .orderBy(sql`rowid`)
    .all();
  const latestByTaskId = new Map<string, { row: (typeof rows)[number]; updatedAt: number }>();
  for (const row of rows) {
    const updatedAt = parseStoredTaskRevision(row.taskJson);
    if (updatedAt === null) continue;
    const current = latestByTaskId.get(row.taskId);
    if (current === undefined || updatedAt >= current.updatedAt) {
      latestByTaskId.set(row.taskId, { row, updatedAt });
    }
  }
  db.transaction((tx) => {
    for (const migration of TASK_STATE_V1_TO_V2_PREPARE_MIGRATIONS) {
      tx.run(sql.raw(migration));
    }
    for (const { row } of latestByTaskId.values()) {
      tx.insert(taskStateTasks).values(row).run();
    }
    for (const migration of TASK_STATE_V1_TO_V2_FINISH_MIGRATIONS) {
      tx.run(sql.raw(migration));
    }
    writeSchemaVersion(tx, 2);
  });
}

/** Task ids named by the version 2 pending ordered outbox rows. */
function readLegacyPendingTaskIds(db: NodeSQLiteDatabase): readonly string[] {
  if (!hasTable(db, 'task_state_projection_outbox')) return [];
  const rows = db
    .select({ factJson: taskStateLegacyProjectionOutbox.factJson })
    .from(taskStateLegacyProjectionOutbox)
    .orderBy(asc(taskStateLegacyProjectionOutbox.sequence))
    .all();
  const taskIds = new Set<string>();
  for (const row of rows) {
    const parsed = legacyProjectionFactSchema.safeParse(parseJson(row.factJson));
    if (parsed.success) taskIds.add(parsed.data.taskId);
  }
  return [...taskIds];
}

/**
 * Replaces the version 2 ordered projection outbox with the version 3 dirty
 * sync set. Every task with a pending outbox row and a stored task row gets
 * one dirty row at the local row's revision; the legacy outbox and journal
 * marker are dropped. Runs in one transaction and records `schema_version = 3`.
 */
function migrateTaskStateV2ToV3(db: NodeSQLiteDatabase): void {
  const pendingTaskIds = readLegacyPendingTaskIds(db);
  db.transaction((tx) => {
    tx.run(sql.raw(TASK_STATE_SYNC_OUTBOX_DDL));
    for (const taskId of pendingTaskIds) {
      const row = tx
        .select({ taskJson: taskStateTasks.taskJson })
        .from(taskStateTasks)
        .where(eq(taskStateTasks.taskId, taskId))
        .get();
      if (row === undefined) continue;
      const revision = parseStoredTaskRevision(row.taskJson);
      if (revision === null) continue;
      tx.insert(taskStateSyncOutbox)
        .values({ taskId, revision })
        .onConflictDoUpdate({
          target: taskStateSyncOutbox.taskId,
          set: { revision },
        })
        .run();
    }
    tx.run(sql.raw(TASK_STATE_DROP_LEGACY_OUTBOX_MIGRATION));
    tx.delete(taskStateMeta).where(eq(taskStateMeta.key, 'projection_journal_id')).run();
    writeSchemaVersion(tx, SCHEMA_VERSION);
  });
}

export function openTaskStateDatabase(dbPath: string): SqliteConnection {
  const connection = openSqliteConnection(dbPath, []);
  const { db } = connection;
  db.run(sql.raw(TASK_STATE_META_DDL));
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
  for (const migration of TASK_STATE_MIGRATIONS) db.run(sql.raw(migration));
  return connection;
}
