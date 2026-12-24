import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const TASK_STATE_MIGRATIONS: string[] = [
  `CREATE TABLE IF NOT EXISTS task_state_tasks (
      task_id TEXT NOT NULL,
      role TEXT NOT NULL,
      chatroom_id TEXT NOT NULL,
      task_json TEXT NOT NULL,
      PRIMARY KEY (task_id, role)
    )`,
  `CREATE INDEX IF NOT EXISTS task_state_tasks_by_chatroom_role
      ON task_state_tasks (chatroom_id, role)`,
  `CREATE TABLE IF NOT EXISTS task_state_tombstones (
      task_key TEXT PRIMARY KEY,
      terminal_updated_at INTEGER NOT NULL
    )`,
  `CREATE TABLE IF NOT EXISTS task_state_attempts (
      task_key TEXT PRIMARY KEY,
      failures INTEGER NOT NULL,
      ladder_json TEXT,
      parked INTEGER NOT NULL
    )`,
  `CREATE TABLE IF NOT EXISTS task_state_markers (
      chatroom_id TEXT NOT NULL,
      role_key TEXT NOT NULL,
      role TEXT NOT NULL,
      task_id TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      PRIMARY KEY (chatroom_id, role_key)
    )`,
  `CREATE TABLE IF NOT EXISTS task_state_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`,
  `CREATE TABLE IF NOT EXISTS task_state_projection_outbox (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      fact_json TEXT NOT NULL
    )`,
];

export const taskStateTasks = sqliteTable(
  'task_state_tasks',
  {
    taskId: text('task_id').notNull(),
    role: text('role').notNull(),
    chatroomId: text('chatroom_id').notNull(),
    taskJson: text('task_json').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.taskId, t.role] }),
    index('task_state_tasks_by_chatroom_role').on(t.chatroomId, t.role),
  ]
);

export const taskStateTombstones = sqliteTable('task_state_tombstones', {
  taskKey: text('task_key').primaryKey(),
  terminalUpdatedAt: integer('terminal_updated_at').notNull(),
});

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

export const taskStateProjectionOutbox = sqliteTable('task_state_projection_outbox', {
  sequence: integer('sequence').primaryKey({ autoIncrement: true }),
  factJson: text('fact_json').notNull(),
});
