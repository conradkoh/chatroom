import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { eq } from 'drizzle-orm';

import { createDrizzleClient, type SqliteConnection } from '../sqlite/drizzle-client.js';
import { coalescingOutboxEntries, DURABLE_COALESCING_STATE_MIGRATIONS } from './schema.js';

export function openDurableCoalescingStateDatabase(path: string): SqliteConnection {
  mkdirSync(dirname(path), { recursive: true });
  const client = new DatabaseSync(path);
  for (const sql of DURABLE_COALESCING_STATE_MIGRATIONS) client.exec(sql);
  const db = createDrizzleClient(client);
  db.update(coalescingOutboxEntries)
    .set({ status: 'pending' })
    .where(eq(coalescingOutboxEntries.status, 'in_flight'))
    .run();
  return { client, db, close: () => client.close() };
}
