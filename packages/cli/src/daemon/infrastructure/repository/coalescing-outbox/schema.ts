import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const DURABLE_COALESCING_STATE_SCHEMA_VERSION = 2;
export const DURABLE_COALESCING_STATE_MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS coalescing_outbox_entries (delivery_key TEXT PRIMARY KEY, payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS coalescing_outbox_quarantine (id INTEGER PRIMARY KEY AUTOINCREMENT, delivery_key TEXT NOT NULL, payload_json TEXT NOT NULL, last_error TEXT NOT NULL, quarantined_at INTEGER NOT NULL)`,
];

export const schemaMeta = sqliteTable('schema_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

export const coalescingOutboxEntries = sqliteTable('coalescing_outbox_entries', {
  deliveryKey: text('delivery_key').primaryKey(),
  payloadJson: text('payload_json').notNull(),
  status: text('status').notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  lastError: text('last_error'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const coalescingOutboxQuarantine = sqliteTable('coalescing_outbox_quarantine', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  deliveryKey: text('delivery_key').notNull(),
  payloadJson: text('payload_json').notNull(),
  lastError: text('last_error').notNull(),
  quarantinedAt: integer('quarantined_at').notNull(),
});
