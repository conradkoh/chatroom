/**
 * Durable schema for one mirror outbox entry.
 *
 * The outbox file is external input: a crashed or edited file crosses the
 * process boundary on every read. Parse it once with this schema and derive
 * the TypeScript types from it, so the runtime check and the static type cannot
 * disagree. Every object is strict, so an unknown field from an older or newer
 * writer fails parsing and reads as absent. The heartbeat then re-queues an
 * upsert for every local record.
 *
 * `kind` is the discriminator: an upsert always carries a payload, and a delete
 * never does. This makes the impossible combination fail to compile.
 */

import { z } from 'zod';

/** Bump this when the on-disk shape changes so old files read as absent. */
export const OUTBOX_VERSION = 1 as const;

/** The two fleet states that the backend stores and the card renders. */
const mirroredFleetStateSchema = z.enum(['running', 'stopped']);
export type MirroredFleetState = z.infer<typeof mirroredFleetStateSchema>;

/** The host-side machine fields that the backend mirrors. */
const outboxPayloadSchema = z.strictObject({
  hostname: z.string().min(1),
  os: z.string().min(1),
  fleetState: mirroredFleetStateSchema,
  fleetImage: z.string().min(1),
  fleetCreatedAt: z.number(),
});
export type OutboxPayload = z.infer<typeof outboxPayloadSchema>;

const outboxEntryFields = {
  version: z.literal(OUTBOX_VERSION),
  machineId: z.string().min(1),
  convexUrl: z.string().min(1),
  attempts: z.number().int().nonnegative(),
  nextAttemptAt: z.number(),
  updatedAt: z.number(),
  // exactOptional matches an optional property under exactOptionalPropertyTypes.
  lastError: z.exactOptional(z.string().min(1)),
};

export const outboxEntrySchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...outboxEntryFields,
    kind: z.literal('upsert'),
    payload: outboxPayloadSchema,
  }),
  z.strictObject({
    ...outboxEntryFields,
    kind: z.literal('delete'),
  }),
]);

/** One pending mirror entry. The union has no representable impossible state. */
export type OutboxEntry = z.infer<typeof outboxEntrySchema>;
export type OutboxUpsertEntry = Extract<OutboxEntry, { kind: 'upsert' }>;
export type OutboxDeleteEntry = Extract<OutboxEntry, { kind: 'delete' }>;
