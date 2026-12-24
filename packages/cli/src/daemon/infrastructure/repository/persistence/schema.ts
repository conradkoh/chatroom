import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const SCHEMA_VERSION = 1;

export const MIGRATIONS: string[] = [
  `CREATE TABLE IF NOT EXISTS schema_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS outbound_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_outbound_events_type ON outbound_events(event_type)`,
  `CREATE INDEX IF NOT EXISTS idx_outbound_events_created ON outbound_events(created_at)`,
  `CREATE TABLE IF NOT EXISTS outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    outbound_event_id INTEGER NOT NULL,
    target TEXT NOT NULL DEFAULT 'convex',
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (outbound_event_id) REFERENCES outbound_events(id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox(status)`,
];

export const schemaMeta = sqliteTable('schema_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

export const outboundEvents = sqliteTable(
  'outbound_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    eventType: text('event_type').notNull(),
    payloadJson: text('payload_json').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('idx_outbound_events_type').on(t.eventType),
    index('idx_outbound_events_created').on(t.createdAt),
  ]
);

export const outboxRows = sqliteTable(
  'outbox',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    outboundEventId: integer('outbound_event_id').notNull(),
    target: text('target').notNull().default('convex'),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('idx_outbox_status').on(t.status)]
);
