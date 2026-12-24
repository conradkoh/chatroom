import { z } from 'zod';

import type { EventStreamQuery } from '../../domain/entities/event-stream-query.js';
import type { HarnessHistoryQuery } from '../../domain/entities/harness-history-query.js';
import type { LogDimensionsQuery } from '../../domain/entities/log-dimensions-query.js';
import type { LogHistoryQuery } from '../../domain/entities/log-history-query.js';

export const harnessHistoryInputSchema = z.object({
  harness: z.string().optional(),
  fromTimestamp: z.number().int().nonnegative().optional(),
  toTimestamp: z.number().int().nonnegative().optional(),
  limit: z.number().int().positive().max(5000).optional(),
}) satisfies z.ZodType<HarnessHistoryQuery>;
export const logHistoryInputSchema = z.object({
  chatroomId: z.string().min(1),
  afterId: z.number().int().nonnegative().optional(),
  beforeId: z.number().int().positive().optional(),
  source: z.string().optional(),
  role: z.string().optional(),
  harness: z.string().optional(),
  fromTimestamp: z.number().int().nonnegative(),
  toTimestamp: z.number().int().nonnegative(),
  limit: z.number().int().positive().max(1000).optional(),
}) satisfies z.ZodType<LogHistoryQuery>;
export const logSourcesInputSchema = z.object({
  limit: z.number().int().positive().max(1000).optional(),
});
export const logDimensionsInputSchema = z.object({
  chatroomId: z.string().min(1),
  fromTimestamp: z.number().int().nonnegative(),
  toTimestamp: z.number().int().nonnegative(),
  limit: z.number().int().positive().max(1000).optional(),
}) satisfies z.ZodType<LogDimensionsQuery>;
export const debugStateInputSchema = z.object({
  chatroomId: z.string().min(1),
});
export const eventStreamHistoryInputSchema = z.object({
  chatroomId: z.string().min(1),
  afterId: z.number().int().nonnegative().optional(),
  beforeId: z.number().int().positive().optional(),
  type: z.string().optional(),
  fromTimestamp: z.number().int().nonnegative().optional(),
  toTimestamp: z.number().int().nonnegative().optional(),
  limit: z.number().int().positive().max(1000).optional(),
}) satisfies z.ZodType<EventStreamQuery>;

/**
 * Wire contract for forwarding a machine command to the daemon
 * log server. The event stream is a discriminated union whose variants carry
 * different fields, so the common envelope is validated here and the
 * variant-specific fields are preserved unchanged.
 */
export const chatroomEventIngestInputSchema = z
  .object({
    type: z.string().min(1),
    timestamp: z.number(),
    chatroomId: z.string().min(1).optional(),
  })
  .passthrough();
