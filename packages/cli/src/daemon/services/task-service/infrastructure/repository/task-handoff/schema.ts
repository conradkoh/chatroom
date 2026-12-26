import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const TASK_HANDOFF_MIGRATIONS: string[] = [
  `CREATE TABLE IF NOT EXISTS task_handoffs (
      chatroom_id TEXT NOT NULL,
      role TEXT NOT NULL,
      task_ids_json TEXT NOT NULL,
      next_task_id TEXT,
      target_role TEXT NOT NULL,
      handed_off_at INTEGER NOT NULL,
      PRIMARY KEY (chatroom_id, role)
    )`,
];

export const taskHandoffs = sqliteTable(
  'task_handoffs',
  {
    chatroomId: text('chatroom_id').notNull(),
    role: text('role').notNull(),
    taskIdsJson: text('task_ids_json').notNull(),
    nextTaskId: text('next_task_id'),
    targetRole: text('target_role').notNull(),
    handedOffAt: integer('handed_off_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.chatroomId, t.role] })]
);
