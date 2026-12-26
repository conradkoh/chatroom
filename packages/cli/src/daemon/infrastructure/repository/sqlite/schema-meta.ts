import type { NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite';
import { sqliteTable, text } from 'drizzle-orm/sqlite-core';

/** The `schema_meta` key/value table shared by the daemon SQLite databases. */
export const schemaMeta = sqliteTable('schema_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

/** Keeps the existing `version` row in sync with the schema the database expects. */
export function recordSchemaVersion(db: NodeSQLiteDatabase, version: number): void {
  db.insert(schemaMeta)
    .values({ key: 'version', value: String(version) })
    .onConflictDoUpdate({ target: schemaMeta.key, set: { value: String(version) } })
    .run();
}
