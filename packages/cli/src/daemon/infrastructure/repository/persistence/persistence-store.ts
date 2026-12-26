import { listHarnessStreamLines } from './harness-stream-repository.js';
import { openPersistenceDatabase } from './open-database.js';
import { appendOutboundEvent } from './outbound-event-repository.js';
import { enqueueOutbox, listPendingOutbox } from './outbox-repository.js';
import type { OutboundEvent } from '../../../domain/entities/outbound-event.js';
import type { SqliteConnection } from '../sqlite/drizzle-client.js';

export type PersistenceStore = {
  append(event: OutboundEvent): void;
  listHarnessStreamLines(opts?: {
    harness?: string | undefined;
    limit?: number | undefined;
  }): ReturnType<typeof listHarnessStreamLines>;
  listPendingOutbox(limit?: number): ReturnType<typeof listPendingOutbox>;
  close(): void;
};

export function createPersistenceStore(dbPath: string): PersistenceStore {
  const connection: SqliteConnection = openPersistenceDatabase(dbPath);
  return {
    append(event) {
      const eventId = appendOutboundEvent(connection.db, event);
      enqueueOutbox(connection.db, eventId);
    },
    listHarnessStreamLines: (opts) => listHarnessStreamLines(connection.db, opts),
    listPendingOutbox: (limit) => listPendingOutbox(connection.db, limit),
    close() {
      connection.close();
    },
  };
}
