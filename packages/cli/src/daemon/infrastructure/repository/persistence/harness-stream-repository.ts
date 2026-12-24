import { desc, eq } from 'drizzle-orm';
import type { NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite';

import type { HarnessStreamReader } from '../../../domain/entities/harness-stream.js';
import type { HarnessStreamLine } from '../../../domain/entities/harness-stream.js';
import type { PersistenceStore } from './persistence-store.js';
import { outboundEvents } from './schema.js';

export type { HarnessStreamLine } from '../../../domain/entities/harness-stream.js';

export function listHarnessStreamLines(
  db: NodeSQLiteDatabase,
  opts: { harness?: string | undefined; limit?: number | undefined } = {}
): HarnessStreamLine[] {
  const limit = opts.limit ?? 500;
  const rows = db
    .select({ payloadJson: outboundEvents.payloadJson })
    .from(outboundEvents)
    .where(eq(outboundEvents.eventType, 'harness.stream'))
    .orderBy(desc(outboundEvents.id))
    .limit(limit)
    .all();

  const parsed = rows
    .map((row) => JSON.parse(row.payloadJson) as HarnessStreamLine)
    .filter((event) => event.type === 'harness.stream');

  if (!opts.harness) return parsed.reverse();
  return parsed.filter((e) => e.harness === opts.harness).reverse();
}

export type HarnessStreamRepository = HarnessStreamReader;

export function createHarnessStreamRepository(
  persistence: PersistenceStore
): HarnessStreamRepository {
  return {
    listLines: (opts) => persistence.listHarnessStreamLines(opts),
  };
}

export function createEmptyHarnessStreamRepository(): HarnessStreamRepository {
  return { listLines: () => [] };
}
