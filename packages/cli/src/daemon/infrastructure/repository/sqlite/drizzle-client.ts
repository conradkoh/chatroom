import type { DatabaseSync } from 'node:sqlite';

import { drizzle, type NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite';

/** One open SQLite file: the raw driver client plus its Drizzle query surface. */
export type SqliteConnection = {
  readonly client: DatabaseSync;
  readonly db: NodeSQLiteDatabase;
  close(): void;
};

/** Fails with a clear message when the running Node.js lacks Drizzle's SQLite driver API. */
// fallow-ignore-next-line unused-export
export function assertDrizzleSqliteSupport(statement: { setReturnArrays?: unknown }): void {
  if (typeof statement.setReturnArrays !== 'function') {
    throw new Error(
      'chatroom requires Node.js 22.16.0 or newer for SQLite (running ' +
        process.versions.node +
        ')'
    );
  }
}

/** Probes the Node.js SQLite API, then wraps the client in a synchronous Drizzle instance. */
export function createDrizzleClient(client: DatabaseSync): NodeSQLiteDatabase {
  assertDrizzleSqliteSupport(client.prepare('SELECT 1'));
  return drizzle({ client });
}
