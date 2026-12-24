import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { TASK_HANDOFF_MIGRATIONS } from './schema.js';
import {
  createDrizzleClient,
  type SqliteConnection,
} from '../../../../../infrastructure/repository/sqlite/drizzle-client.js';

export function openTaskHandoffDatabase(dbPath: string): SqliteConnection {
  mkdirSync(dirname(dbPath), { recursive: true });
  const client = new DatabaseSync(dbPath);
  for (const migration of TASK_HANDOFF_MIGRATIONS) client.exec(migration);
  const db = createDrizzleClient(client);
  return { client, db, close: () => client.close() };
}
