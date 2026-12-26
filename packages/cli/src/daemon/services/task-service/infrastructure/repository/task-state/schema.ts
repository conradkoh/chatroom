import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

const TASK_STATE_TASKS_DDL = `CREATE TABLE IF NOT EXISTS task_state_tasks (
      task_id TEXT PRIMARY KEY,
      chatroom_id TEXT NOT NULL,
      role TEXT NOT NULL,
      task_json TEXT NOT NULL
    )`;
const TASK_STATE_TASKS_INDEX_DDL = `CREATE INDEX IF NOT EXISTS task_state_tasks_by_chatroom_role
      ON task_state_tasks (chatroom_id, role)`;
const TASK_STATE_ATTEMPTS_DDL = `CREATE TABLE IF NOT EXISTS task_state_attempts (
      task_key TEXT PRIMARY KEY,
      failures INTEGER NOT NULL,
      ladder_json TEXT,
      parked INTEGER NOT NULL
    )`;
const TASK_STATE_MARKERS_DDL = `CREATE TABLE IF NOT EXISTS task_state_markers (
      chatroom_id TEXT NOT NULL,
      role_key TEXT NOT NULL,
      role TEXT NOT NULL,
      task_id TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      PRIMARY KEY (chatroom_id, role_key)
    )`;
export const TASK_STATE_META_DDL = `CREATE TABLE IF NOT EXISTS task_state_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`;
export const TASK_STATE_SYNC_OUTBOX_DDL = `CREATE TABLE IF NOT EXISTS task_state_sync_outbox (
      task_id TEXT PRIMARY KEY,
      revision INTEGER NOT NULL
    )`;

/** Current task-state SQLite DDL; fresh stores create every table and index. */
export const TASK_STATE_MIGRATIONS: string[] = [
  TASK_STATE_TASKS_DDL,
  TASK_STATE_TASKS_INDEX_DDL,
  TASK_STATE_ATTEMPTS_DDL,
  TASK_STATE_MARKERS_DDL,
  TASK_STATE_META_DDL,
  TASK_STATE_SYNC_OUTBOX_DDL,
];

/**
 * Version 1 to 2 task-table rebuild: move the version 1 table aside, then
 * create the task-id-keyed table. The opener copies the latest row per task.
 */
export const TASK_STATE_V1_TO_V2_PREPARE_MIGRATIONS: string[] = [
  `DROP TABLE IF EXISTS task_state_tasks_v1_legacy`,
  `ALTER TABLE task_state_tasks RENAME TO task_state_tasks_v1_legacy`,
  `DROP INDEX IF EXISTS task_state_tasks_by_chatroom_role`,
  TASK_STATE_TASKS_DDL,
];

/** Version 1 to 2 finish: drop the legacy table, rebuild its index, drop tombstones. */
export const TASK_STATE_V1_TO_V2_FINISH_MIGRATIONS: string[] = [
  `DROP TABLE task_state_tasks_v1_legacy`,
  TASK_STATE_TASKS_INDEX_DDL,
  `DROP TABLE IF EXISTS task_state_tombstones`,
];

/** Creates the version 3 dirty sync set and drops the version 2 ordered outbox. */
export const TASK_STATE_DROP_LEGACY_OUTBOX_MIGRATION = `DROP TABLE IF EXISTS task_state_projection_outbox`;

export const taskStateTasks = sqliteTable(
  'task_state_tasks',
  {
    taskId: text('task_id').primaryKey(),
    chatroomId: text('chatroom_id').notNull(),
    role: text('role').notNull(),
    taskJson: text('task_json').notNull(),
  },
  (t) => [index('task_state_tasks_by_chatroom_role').on(t.chatroomId, t.role)]
);

export const taskStateAttempts = sqliteTable('task_state_attempts', {
  taskKey: text('task_key').primaryKey(),
  failures: integer('failures').notNull(),
  ladderJson: text('ladder_json'),
  parked: integer('parked').notNull(),
});

export const taskStateMarkers = sqliteTable(
  'task_state_markers',
  {
    chatroomId: text('chatroom_id').notNull(),
    roleKey: text('role_key').notNull(),
    role: text('role').notNull(),
    taskId: text('task_id').notNull(),
    startedAt: integer('started_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.chatroomId, t.roleKey] })]
);

export const taskStateMeta = sqliteTable('task_state_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

export const taskStateSyncOutbox = sqliteTable('task_state_sync_outbox', {
  taskId: text('task_id').primaryKey(),
  revision: integer('revision').notNull(),
});

/** Legacy version 2 ordered projection outbox; read only while migrating to version 3. */
export const taskStateLegacyProjectionOutbox = sqliteTable('task_state_projection_outbox', {
  sequence: integer('sequence').primaryKey({ autoIncrement: true }),
  factJson: text('fact_json').notNull(),
});
