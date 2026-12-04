/**
 * Causal position of one lifecycle fact in the daemon's durable SQLite outbox.
 *
 * `journalId` identifies the durable queue file; `sequence` is that queue's
 * AUTOINCREMENT row id. A reader accepts a position only when the journal
 * matches its recorded floor and the sequence is strictly greater. The pair is
 * materialized from the persisted row at dequeue, so it survives retry, restart
 * and lease replay.
 */
export type LifecycleOutboxOrder = { journalId: string; sequence: number };
