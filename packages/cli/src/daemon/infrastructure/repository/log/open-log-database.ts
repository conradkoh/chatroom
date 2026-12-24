import { MIGRATIONS, SCHEMA_VERSION } from './schema.js';
import type { SqliteConnection } from '../sqlite/drizzle-client.js';
import { openSqliteConnection } from '../sqlite/open-sqlite-connection.js';
import { recordSchemaVersion } from '../sqlite/schema-meta.js';

export type LogDatabase = SqliteConnection;

const LOG_PRAGMAS = [
  'PRAGMA journal_mode = WAL',
  'PRAGMA busy_timeout = 5000',
  'PRAGMA synchronous = NORMAL',
];

export function openLogDatabase(dbPath: string): LogDatabase {
  const connection = openSqliteConnection(dbPath, MIGRATIONS, LOG_PRAGMAS);
  recordSchemaVersion(connection.db, SCHEMA_VERSION);
  return connection;
}
