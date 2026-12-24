import { MIGRATIONS, SCHEMA_VERSION } from './schema.js';
import type { SqliteConnection } from '../sqlite/drizzle-client.js';
import { openSqliteConnection } from '../sqlite/open-sqlite-connection.js';
import { recordSchemaVersion } from '../sqlite/schema-meta.js';

export function openPersistenceDatabase(dbPath: string): SqliteConnection {
  const connection = openSqliteConnection(dbPath, MIGRATIONS);
  recordSchemaVersion(connection.db, SCHEMA_VERSION);
  return connection;
}
