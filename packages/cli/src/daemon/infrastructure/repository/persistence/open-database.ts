import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { MIGRATIONS, SCHEMA_VERSION, schemaMeta } from './schema.js';
import { createDrizzleClient, type SqliteConnection } from '../sqlite/drizzle-client.js';

export function openPersistenceDatabase(dbPath: string): SqliteConnection {
  mkdirSync(dirname(dbPath), { recursive: true });
  const client = new DatabaseSync(dbPath);
  for (const migration of MIGRATIONS) client.exec(migration);
  const db = createDrizzleClient(client);
  db.insert(schemaMeta)
    .values({ key: 'version', value: String(SCHEMA_VERSION) })
    .onConflictDoUpdate({ target: schemaMeta.key, set: { value: String(SCHEMA_VERSION) } })
    .run();
  return { client, db, close: () => client.close() };
}
