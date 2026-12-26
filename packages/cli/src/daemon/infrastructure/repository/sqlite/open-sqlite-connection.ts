import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { createDrizzleClient, type SqliteConnection } from './drizzle-client.js';

/** Opens one SQLite file, applies PRAGMAs and DDL, then wraps it in Drizzle. */
export function openSqliteConnection(
  dbPath: string,
  migrations: readonly string[],
  pragmas: readonly string[] = []
): SqliteConnection {
  mkdirSync(dirname(dbPath), { recursive: true });
  const client = new DatabaseSync(dbPath);
  for (const pragma of pragmas) client.exec(pragma);
  for (const migration of migrations) client.exec(migration);
  return { client, db: createDrizzleClient(client), close: () => client.close() };
}
