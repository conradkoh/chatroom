import { integer, text } from 'drizzle-orm/sqlite-core';

/** Payload column shared by durable outbox row tables. */
export function outboxPayloadColumns() {
  return {
    payloadJson: text('payload_json').notNull(),
  };
}

/** Delivery and retry columns shared by durable outbox row tables. */
export function outboxAttemptColumns() {
  return {
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  };
}
