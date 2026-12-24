import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { MIGRATIONS, SCHEMA_VERSION, schemaMeta } from './schema.js';
import { createDrizzleClient, type SqliteConnection } from '../sqlite/drizzle-client.js';

export type LogDatabase = SqliteConnection;

export function openLogDatabase(dbPath: string): LogDatabase {
  mkdirSync(dirname(dbPath), { recursive: true });
  const client = new DatabaseSync(dbPath);
  client.exec('PRAGMA journal_mode = WAL');
  client.exec('PRAGMA busy_timeout = 5000');
  client.exec('PRAGMA synchronous = NORMAL');
  for (const migration of MIGRATIONS) client.exec(migration);
  const db = createDrizzleClient(client);
  db.insert(schemaMeta)
    .values({ key: 'version', value: String(SCHEMA_VERSION) })
    .onConflictDoUpdate({ target: schemaMeta.key, set: { value: String(SCHEMA_VERSION) } })
    .run();
  return { client, db, close: () => client.close() };
}
