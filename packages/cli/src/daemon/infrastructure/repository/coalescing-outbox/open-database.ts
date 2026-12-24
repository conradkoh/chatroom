import { eq } from 'drizzle-orm';

import { coalescingOutboxEntries, DURABLE_COALESCING_STATE_MIGRATIONS } from './schema.js';
import type { SqliteConnection } from '../sqlite/drizzle-client.js';
import { openSqliteConnection } from '../sqlite/open-sqlite-connection.js';

export function openDurableCoalescingStateDatabase(path: string): SqliteConnection {
  const connection = openSqliteConnection(path, DURABLE_COALESCING_STATE_MIGRATIONS);
  connection.db
    .update(coalescingOutboxEntries)
    .set({ status: 'pending' })
    .where(eq(coalescingOutboxEntries.status, 'in_flight'))
    .run();
  return connection;
}
