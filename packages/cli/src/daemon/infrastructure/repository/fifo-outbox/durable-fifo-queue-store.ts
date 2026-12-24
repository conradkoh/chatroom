import { randomUUID } from 'node:crypto';

import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { openDurableFifoQueueDatabase } from './open-database.js';
import { fifoOutboxEntries } from './schema.js';
import type { SqliteConnection } from '../sqlite/drizzle-client.js';
import { schemaMeta } from '../sqlite/schema-meta.js';

export type DurableFifoQueueEntry = {
  id: number;
  deliveryKey: string;
  payloadJson: string;
  attempts: number;
};
export type DurableFifoQueueStore = {
  /**
   * Stable random identifier for this durable queue's lifecycle journal.
   * Inserted once under `schema_meta` and preserved across process restarts so
   * a reader can compare causal positions within the same journal.
   */
  getOrCreateJournalId(): string;
  enqueue(key: string, payloadJson: string): number;
  claimNextBatch(key: string, limit: number): DurableFifoQueueEntry[];
  markDone(id: number): void;
  markPending(id: number): void;
  updatePayload(id: number, payloadJson: string): void;
  markPendingRetry(id: number, error: unknown): void;
  quarantine(id: number, error: unknown): void;
  listPendingKeys(): string[];
  listPendingForRecovery(key: string): DurableFifoQueueEntry[];
  close(): void;
};
export function openDurableFifoQueueStore(dbPath: string): DurableFifoQueueStore {
  const connection: SqliteConnection = openDurableFifoQueueDatabase(dbPath);
  const { db } = connection;
  return {
    getOrCreateJournalId: () => {
      const existing = db
        .select({ value: schemaMeta.value })
        .from(schemaMeta)
        .where(eq(schemaMeta.key, 'lifecycle_journal_id'))
        .get();
      if (existing) return existing.value;
      const journalId = randomUUID();
      db.insert(schemaMeta)
        .values({ key: 'lifecycle_journal_id', value: journalId })
        .onConflictDoNothing()
        .run();
      const stored = db
        .select({ value: schemaMeta.value })
        .from(schemaMeta)
        .where(eq(schemaMeta.key, 'lifecycle_journal_id'))
        .get();
      if (!stored) throw new Error('Missing lifecycle_journal_id in schema_meta');
      return stored.value;
    },
    enqueue: (key, payloadJson) => {
      const now = Date.now();
      const row = db
        .insert(fifoOutboxEntries)
        .values({
          deliveryKey: key,
          payloadJson,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: fifoOutboxEntries.id })
        .get();
      return Number(row.id);
    },
    claimNextBatch: (key, limit) => {
      const pendingIds = db
        .select({ id: fifoOutboxEntries.id })
        .from(fifoOutboxEntries)
        .where(and(eq(fifoOutboxEntries.deliveryKey, key), eq(fifoOutboxEntries.status, 'pending')))
        .orderBy(asc(fifoOutboxEntries.id))
        .limit(limit);
      return db
        .update(fifoOutboxEntries)
        .set({
          status: 'in_flight',
          attempts: sql`${fifoOutboxEntries.attempts} + 1`,
          updatedAt: Date.now(),
        })
        .where(inArray(fifoOutboxEntries.id, pendingIds))
        .returning({
          id: fifoOutboxEntries.id,
          deliveryKey: fifoOutboxEntries.deliveryKey,
          payloadJson: fifoOutboxEntries.payloadJson,
          attempts: fifoOutboxEntries.attempts,
        })
        .all();
    },
    markDone: (id) => {
      db.delete(fifoOutboxEntries).where(eq(fifoOutboxEntries.id, id)).run();
    },
    markPending: (id) => {
      db.update(fifoOutboxEntries)
        .set({ status: 'pending', lastError: null, updatedAt: Date.now() })
        .where(eq(fifoOutboxEntries.id, id))
        .run();
    },
    updatePayload: (id, payloadJson) => {
      db.update(fifoOutboxEntries)
        .set({ payloadJson, updatedAt: Date.now() })
        .where(eq(fifoOutboxEntries.id, id))
        .run();
    },
    markPendingRetry: (id, error) => {
      db.update(fifoOutboxEntries)
        .set({ status: 'pending', lastError: String(error), updatedAt: Date.now() })
        .where(eq(fifoOutboxEntries.id, id))
        .run();
    },
    quarantine: (id, error) => {
      db.update(fifoOutboxEntries)
        .set({ status: 'quarantined', lastError: String(error), updatedAt: Date.now() })
        .where(eq(fifoOutboxEntries.id, id))
        .run();
    },
    listPendingKeys: () =>
      db
        .selectDistinct({ key: fifoOutboxEntries.deliveryKey })
        .from(fifoOutboxEntries)
        .where(inArray(fifoOutboxEntries.status, ['pending', 'in_flight']))
        .all()
        .map((row) => String(row.key)),
    listPendingForRecovery: (key) =>
      db
        .select({
          id: fifoOutboxEntries.id,
          deliveryKey: fifoOutboxEntries.deliveryKey,
          payloadJson: fifoOutboxEntries.payloadJson,
          attempts: fifoOutboxEntries.attempts,
        })
        .from(fifoOutboxEntries)
        .where(
          and(
            eq(fifoOutboxEntries.deliveryKey, key),
            inArray(fifoOutboxEntries.status, ['pending', 'in_flight'])
          )
        )
        .orderBy(asc(fifoOutboxEntries.id))
        .all(),
    close: () => connection.close(),
  };
}
