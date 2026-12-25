// fallow-ignore-file complexity

/**
 * Pure validation for the durable machine action stream cursor.
 *
 * The cursor binds the daemon to one stream incarnation and records the last
 * accepted position. Missing identity or malformed fields return null so the
 * consumer resets and replays instead of trusting bad durable state.
 */

import type { MachineSyncCursor } from '../../../domain/entities/machine-action-stream.js';

function validateCursorStreamId(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && value.length > 0);
}

function validateCursorAppliedSeq(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/** Parses a persisted cursor record; returns null when unbound or malformed. */
// fallow-ignore-next-line complexity
export function parseMachineSyncCursor(value: unknown): MachineSyncCursor | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as { streamId?: unknown; appliedSeq?: unknown };
  if (!validateCursorStreamId(raw.streamId) || !validateCursorAppliedSeq(raw.appliedSeq)) {
    return null;
  }
  return { streamId: raw.streamId, appliedSeq: raw.appliedSeq };
}
