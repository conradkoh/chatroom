import { sql } from 'drizzle-orm';
import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const SCHEMA_VERSION = 3;
export const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS log_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp INTEGER NOT NULL,
    level TEXT NOT NULL,
    source TEXT NOT NULL,
    stream TEXT,
    message TEXT NOT NULL,
    metadata_json TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_log_entries_source_id ON log_entries(source, id)`,
  `CREATE INDEX IF NOT EXISTS idx_log_entries_chatroom_timestamp_id ON log_entries(json_extract(metadata_json, '$.chatroomId'), timestamp, id)`,
  `CREATE INDEX IF NOT EXISTS idx_log_entries_chatroom_role_timestamp_id ON log_entries(json_extract(metadata_json, '$.chatroomId'), json_extract(metadata_json, '$.role'), timestamp, id)`,
  `CREATE INDEX IF NOT EXISTS idx_log_entries_chatroom_harness_timestamp_id ON log_entries(json_extract(metadata_json, '$.chatroomId'), json_extract(metadata_json, '$.harness'), timestamp, id)`,
  `CREATE INDEX IF NOT EXISTS idx_log_entries_chatroom_source_timestamp_id ON log_entries(json_extract(metadata_json, '$.chatroomId'), source, timestamp, id)`,
  `CREATE TABLE IF NOT EXISTS event_stream_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp INTEGER NOT NULL,
    type TEXT NOT NULL,
    payload_json TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_event_stream_entries_timestamp_id ON event_stream_entries(timestamp, id)`,
  `CREATE INDEX IF NOT EXISTS idx_event_stream_entries_chatroom_id ON event_stream_entries(json_extract(payload_json, '$.chatroomId'), id)`,
];

export const schemaMeta = sqliteTable('schema_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

export const logEntries = sqliteTable(
  'log_entries',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    timestamp: integer('timestamp').notNull(),
    level: text('level').notNull(),
    source: text('source').notNull(),
    stream: text('stream'),
    message: text('message').notNull(),
    metadataJson: text('metadata_json'),
  },
  (t) => [
    index('idx_log_entries_source_id').on(t.source, t.id),
    index('idx_log_entries_chatroom_timestamp_id').on(
      sql`json_extract(metadata_json, '$.chatroomId')`,
      t.timestamp,
      t.id
    ),
    index('idx_log_entries_chatroom_role_timestamp_id').on(
      sql`json_extract(metadata_json, '$.chatroomId')`,
      sql`json_extract(metadata_json, '$.role')`,
      t.timestamp,
      t.id
    ),
    index('idx_log_entries_chatroom_harness_timestamp_id').on(
      sql`json_extract(metadata_json, '$.chatroomId')`,
      sql`json_extract(metadata_json, '$.harness')`,
      t.timestamp,
      t.id
    ),
    index('idx_log_entries_chatroom_source_timestamp_id').on(
      sql`json_extract(metadata_json, '$.chatroomId')`,
      t.source,
      t.timestamp,
      t.id
    ),
  ]
);

export const eventStreamEntries = sqliteTable(
  'event_stream_entries',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    timestamp: integer('timestamp').notNull(),
    type: text('type').notNull(),
    payloadJson: text('payload_json').notNull(),
  },
  (t) => [
    index('idx_event_stream_entries_timestamp_id').on(t.timestamp, t.id),
    index('idx_event_stream_entries_chatroom_id').on(
      sql`json_extract(payload_json, '$.chatroomId')`,
      t.id
    ),
  ]
);
