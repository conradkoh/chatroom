/**
 * Durable schema for one backend delete.
 *
 * Slice 2 mirrored identity and state through this outbox. Slice 3 makes the
 * in-machine daemon the single writer of its machine row, so the only host
 * backend write that remains is the delete. One file per machine id holds one
 * pending delete and its retry state.
 *
 * The outbox file is external input: a crashed or edited file crosses the
 * process boundary on every read. Parse it once with this schema and derive the
 * type from it, so the runtime check and the static type cannot disagree. Every
 * object is strict, so an unknown field from an older writer fails parsing and
 * reads as absent.
 */

import { z } from 'zod';

/** Bump this when the on-disk shape changes so old files read as absent. */
export const OUTBOX_VERSION = 2 as const;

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

export const outboxEntrySchema = z.strictObject({
  ...outboxEntryFields,
  kind: z.literal('delete'),
});

/** One pending backend delete. */
export type OutboxEntry = z.infer<typeof outboxEntrySchema>;
export type OutboxDeleteEntry = OutboxEntry;
