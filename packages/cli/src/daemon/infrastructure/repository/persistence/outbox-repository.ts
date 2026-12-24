import { asc, eq } from 'drizzle-orm';
import type { NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite';

import { outboxRows } from './schema.js';

export type OutboxStatus = 'pending' | 'done' | 'failed';

export function enqueueOutbox(
  db: NodeSQLiteDatabase,
  outboundEventId: number,
  target = 'convex'
): number {
  const now = Date.now();
  const result = db
    .insert(outboxRows)
    .values({
      outboundEventId,
      target,
      status: 'pending',
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return Number(result.lastInsertRowid);
}

export function listPendingOutbox(
  db: NodeSQLiteDatabase,
  limit = 100
): {
  id: number;
  outboundEventId: number;
  target: string;
}[] {
  return db
    .select({
      id: outboxRows.id,
      outboundEventId: outboxRows.outboundEventId,
      target: outboxRows.target,
    })
    .from(outboxRows)
    .where(eq(outboxRows.status, 'pending'))
    .orderBy(asc(outboxRows.id))
    .limit(limit)
    .all();
}
