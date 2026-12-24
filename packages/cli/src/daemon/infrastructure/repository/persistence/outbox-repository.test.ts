import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { openPersistenceDatabase } from './open-database.js';
import { appendOutboundEvent } from './outbound-event-repository.js';
import { enqueueOutbox, listPendingOutbox } from './outbox-repository.js';

function tempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'v2-outbox-'));
  return join(dir, 'events.sqlite');
}

describe('outbox', () => {
  it('enqueues pending row linked to outbound event', () => {
    const connection = openPersistenceDatabase(tempDbPath());
    try {
      const eventId = appendOutboundEvent(connection.db, {
        type: 'heartbeat',
        machineId: 'machine-1',
      });
      const outboxId = enqueueOutbox(connection.db, eventId);
      expect(outboxId).toBeGreaterThan(0);

      const pending = listPendingOutbox(connection.db);
      expect(pending).toEqual([{ id: outboxId, outboundEventId: eventId, target: 'convex' }]);
    } finally {
      connection.close();
    }
  });

  it('respects limit when listing pending rows', () => {
    const connection = openPersistenceDatabase(tempDbPath());
    try {
      for (let i = 0; i < 3; i++) {
        const eventId = appendOutboundEvent(connection.db, {
          type: 'heartbeat',
          machineId: `m-${i}`,
        });
        enqueueOutbox(connection.db, eventId);
      }

      expect(listPendingOutbox(connection.db, 2)).toHaveLength(2);
    } finally {
      connection.close();
    }
  });
});
