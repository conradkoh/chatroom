import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { eq } from 'drizzle-orm';

import { createDrizzleClient, type SqliteConnection } from '../sqlite/drizzle-client.js';
import { DURABLE_FIFO_QUEUE_MIGRATIONS, fifoOutboxEntries } from './schema.js';

export function openDurableFifoQueueDatabase(dbPath: string): SqliteConnection {
  mkdirSync(dirname(dbPath), { recursive: true });
  const client = new DatabaseSync(dbPath);
  for (const sql of DURABLE_FIFO_QUEUE_MIGRATIONS) client.exec(sql);
  const db = createDrizzleClient(client);
  db.update(fifoOutboxEntries)
    .set({ status: 'pending', updatedAt: Date.now() })
    .where(eq(fifoOutboxEntries.status, 'in_flight'))
    .run();
  return { client, db, close: () => client.close() };
}
