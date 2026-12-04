import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { DURABLE_FIFO_QUEUE_MIGRATIONS } from './durable-fifo-queue-schema.js';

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
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  for (const sql of DURABLE_FIFO_QUEUE_MIGRATIONS) db.exec(sql);
  db.prepare(
    "UPDATE fifo_outbox_entries SET status='pending', updated_at=? WHERE status='in_flight'"
  ).run(Date.now());
  return {
    getOrCreateJournalId: () => {
      const existing = db
        .prepare("SELECT value FROM schema_meta WHERE key='lifecycle_journal_id'")
        .get() as { value: string } | undefined;
      if (existing) return existing.value;
      const journalId = randomUUID();
      db.prepare(
        "INSERT OR IGNORE INTO schema_meta(key,value) VALUES('lifecycle_journal_id',?)"
      ).run(journalId);
      return (
        db.prepare("SELECT value FROM schema_meta WHERE key='lifecycle_journal_id'").get() as {
          value: string;
        }
      ).value;
    },
    enqueue: (key, payloadJson) => {
      const now = Date.now();
      return Number(
        (
          db
            .prepare(
              'INSERT INTO fifo_outbox_entries(delivery_key,payload_json,created_at,updated_at) VALUES(?,?,?,?) RETURNING id'
            )
            .get(key, payloadJson, now, now) as { id: number }
        ).id
      );
    },
    claimNextBatch: (key, limit) =>
      db
        .prepare(
          "UPDATE fifo_outbox_entries SET status='in_flight', attempts=attempts+1, updated_at=? WHERE id IN (SELECT id FROM fifo_outbox_entries WHERE delivery_key=? AND status='pending' ORDER BY id LIMIT ?) RETURNING id, delivery_key as deliveryKey, payload_json as payloadJson, attempts"
        )
        .all(Date.now(), key, limit) as DurableFifoQueueEntry[],
    markDone: (id) => {
      db.prepare('DELETE FROM fifo_outbox_entries WHERE id=?').run(id);
    },
    markPending: (id) => {
      db.prepare(
        "UPDATE fifo_outbox_entries SET status='pending', last_error=NULL, updated_at=? WHERE id=?"
      ).run(Date.now(), id);
    },
    updatePayload: (id, payloadJson) => {
      db.prepare('UPDATE fifo_outbox_entries SET payload_json=?, updated_at=? WHERE id=?').run(
        payloadJson,
        Date.now(),
        id
      );
    },
    markPendingRetry: (id, error) => {
      db.prepare(
        "UPDATE fifo_outbox_entries SET status='pending', last_error=?, updated_at=? WHERE id=?"
      ).run(String(error), Date.now(), id);
    },
    quarantine: (id, error) => {
      db.prepare(
        "UPDATE fifo_outbox_entries SET status='quarantined', last_error=?, updated_at=? WHERE id=?"
      ).run(String(error), Date.now(), id);
    },
    listPendingKeys: () =>
      db
        .prepare(
          "SELECT DISTINCT delivery_key as key FROM fifo_outbox_entries WHERE status IN ('pending','in_flight')"
        )
        .all()
        .map((row) => String((row as { key: string }).key)),
    listPendingForRecovery: (key) =>
      db
        .prepare(
          "SELECT id, delivery_key as deliveryKey, payload_json as payloadJson, attempts FROM fifo_outbox_entries WHERE delivery_key=? AND status IN ('pending','in_flight') ORDER BY id"
        )
        .all(key) as DurableFifoQueueEntry[],
    close: () => db.close(),
  };
}
