import type { NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite';

import type { OutboundEvent } from '../../../domain/entities/outbound-event.js';
import { outboundEvents } from './schema.js';

export function appendOutboundEvent(db: NodeSQLiteDatabase, event: OutboundEvent): number {
  const now = Date.now();
  const result = db
    .insert(outboundEvents)
    .values({
      eventType: event.type,
      payloadJson: JSON.stringify(event),
      createdAt: now,
    })
    .run();
  return Number(result.lastInsertRowid);
}
