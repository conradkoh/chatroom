import { TASK_HANDOFF_MIGRATIONS } from './schema.js';
import type { SqliteConnection } from '../../../../../infrastructure/repository/sqlite/drizzle-client.js';
import { openSqliteConnection } from '../../../../../infrastructure/repository/sqlite/open-sqlite-connection.js';

export function openTaskHandoffDatabase(dbPath: string): SqliteConnection {
  return openSqliteConnection(dbPath, TASK_HANDOFF_MIGRATIONS);
}
