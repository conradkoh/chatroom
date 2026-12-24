import { and, eq, inArray, sql } from 'drizzle-orm';

import type { SqliteConnection } from '../sqlite/drizzle-client.js';
import { openDurableCoalescingStateDatabase } from './open-database.js';
import { coalescingOutboxEntries, coalescingOutboxQuarantine } from './schema.js';

export type DurableCoalescingStateStore = {
  upsertPending(key: string, payloadJson: string): void;
  getPending(key: string): { payloadJson: string; attempts: number } | null;
  markDone(key: string): void;
  markPendingRetry(key: string, error: unknown): void;
  /** Archive a rejected snapshot; the caller owns removal of the current state. */
  quarantine(key: string, payloadJson: string, error: unknown): void;
  listPendingKeys(): string[];
  close(): void;
};
export function openDurableCoalescingStateStore(path: string): DurableCoalescingStateStore {
  const connection: SqliteConnection = openDurableCoalescingStateDatabase(path);
  const { db } = connection;
  return {
    upsertPending: (key, payload) => {
      const now = Date.now();
      db.insert(coalescingOutboxEntries)
        .values({
          deliveryKey: key,
          payloadJson: payload,
          status: 'pending',
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: coalescingOutboxEntries.deliveryKey,
          set: { payloadJson: payload, status: 'pending', updatedAt: now },
        })
        .run();
    },
    getPending: (key) =>
      db
        .select({
          payloadJson: coalescingOutboxEntries.payloadJson,
          attempts: coalescingOutboxEntries.attempts,
        })
        .from(coalescingOutboxEntries)
        .where(
          and(
            eq(coalescingOutboxEntries.deliveryKey, key),
            inArray(coalescingOutboxEntries.status, ['pending', 'in_flight'])
          )
        )
        .get() ?? null,
    markDone: (key) => {
      db.delete(coalescingOutboxEntries)
        .where(eq(coalescingOutboxEntries.deliveryKey, key))
        .run();
    },
    markPendingRetry: (key, error) => {
      db.update(coalescingOutboxEntries)
        .set({
          status: 'pending',
          lastError: String(error),
          attempts: sql`${coalescingOutboxEntries.attempts} + 1`,
          updatedAt: Date.now(),
        })
        .where(eq(coalescingOutboxEntries.deliveryKey, key))
        .run();
    },
    quarantine: (key, payloadJson, error) => {
      db.insert(coalescingOutboxQuarantine)
        .values({
          deliveryKey: key,
          payloadJson,
          lastError: String(error),
          quarantinedAt: Date.now(),
        })
        .run();
    },
    listPendingKeys: () =>
      db
        .select({ key: coalescingOutboxEntries.deliveryKey })
        .from(coalescingOutboxEntries)
        .where(inArray(coalescingOutboxEntries.status, ['pending', 'in_flight']))
        .all()
        .map((r) => String(r.key)),
    close: () => connection.close(),
  };
}
