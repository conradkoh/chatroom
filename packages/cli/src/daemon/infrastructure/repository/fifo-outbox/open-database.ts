import { eq } from 'drizzle-orm';

import { DURABLE_FIFO_QUEUE_MIGRATIONS, fifoOutboxEntries } from './schema.js';
import type { SqliteConnection } from '../sqlite/drizzle-client.js';
import { openSqliteConnection } from '../sqlite/open-sqlite-connection.js';

export function openDurableFifoQueueDatabase(dbPath: string): SqliteConnection {
  const connection = openSqliteConnection(dbPath, DURABLE_FIFO_QUEUE_MIGRATIONS);
  connection.db
    .update(fifoOutboxEntries)
    .set({ status: 'pending', updatedAt: Date.now() })
    .where(eq(fifoOutboxEntries.status, 'in_flight'))
    .run();
  return connection;
}
