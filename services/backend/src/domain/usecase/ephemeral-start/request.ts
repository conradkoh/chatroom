/**
 * Ephemeral start request — the accept path and the read guard.
 *
 * `requestEphemeralStart` is the only mutation that inserts a request row. It
 * is serializable, so a check-then-insert on `(userId, idempotencyKey)` cannot
 * race a second call: the second call reads the first row and returns it.
 *
 * `getEphemeralStart` is the whole UI read path. One document by id, plus an
 * owner check. A foreign row and an absent row both return `null`, so a caller
 * cannot probe another user's request.
 */

import { ConvexError } from 'convex/values';

import { BACKEND_ERROR_CODES } from '../../../../config/errorCodes';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import type { EphemeralStartStatus } from '../../entities/ephemeral-start';
import {
  EPHEMERAL_START_MAX_IDEMPOTENCY_KEY_LENGTH,
  EPHEMERAL_START_QUEUE_DEADLINE_MS,
  initialSteps,
  isValidIdempotencyKey,
} from '../../entities/ephemeral-start';

export interface RequestEphemeralStartInput {
  userId: Id<'users'>;
  idempotencyKey: string;
  /**
   * The workspace host that must claim the request. Absent keeps the any-host
   * claim. A workspace copy pins the request to the host with the source.
   */
  targetHostId?: string | undefined;
  /** Override the accept time. Callers inside one transaction share one `now`. */
  now?: number | undefined;
}

export interface RequestEphemeralStartResult {
  requestId: Id<'chatroom_ephemeralStartRequests'>;
  status: EphemeralStartStatus;
}

export interface GetEphemeralStartInput {
  userId: Id<'users'>;
  requestId: Id<'chatroom_ephemeralStartRequests'>;
}

/** One request as the UI reads it. The claim session id stays private. */
export type EphemeralStartRecord = Omit<
  Doc<'chatroom_ephemeralStartRequests'>,
  'claimedBySessionId'
>;

/** Drop the claim session id from one stored row. */
function toStartRecord(row: Doc<'chatroom_ephemeralStartRequests'>): EphemeralStartRecord {
  const record = { ...row };
  delete record.claimedBySessionId;
  return record;
}

function invalidIdempotencyKey(): ConvexError<{ code: string; message: string; fields: string[] }> {
  return new ConvexError({
    code: BACKEND_ERROR_CODES.VALIDATION_ERROR,
    message: `idempotencyKey must be between 1 and ${EPHEMERAL_START_MAX_IDEMPOTENCY_KEY_LENGTH} characters`,
    fields: ['idempotencyKey'],
  });
}

/**
 * Accept one start request for the owner. The same `(userId, idempotencyKey)`
 * returns the existing request and never inserts a second row.
 */
// fallow-ignore-next-line complexity
export async function requestEphemeralStart(
  ctx: MutationCtx,
  input: RequestEphemeralStartInput
): Promise<RequestEphemeralStartResult> {
  const idempotencyKey = input.idempotencyKey.trim();
  if (!isValidIdempotencyKey(idempotencyKey)) throw invalidIdempotencyKey();

  const existing = await ctx.db
    .query('chatroom_ephemeralStartRequests')
    .withIndex('by_userId_idempotencyKey', (q) =>
      q.eq('userId', input.userId).eq('idempotencyKey', idempotencyKey)
    )
    .first();
  if (existing !== null) {
    return { requestId: existing._id, status: existing.status };
  }

  const now = input.now ?? Date.now();
  const requestId = await ctx.db.insert('chatroom_ephemeralStartRequests', {
    userId: input.userId,
    idempotencyKey,
    status: 'queued',
    steps: initialSteps(),
    attemptCount: 0,
    queueDeadline: now + EPHEMERAL_START_QUEUE_DEADLINE_MS,
    ...(input.targetHostId === undefined ? {} : { targetHostId: input.targetHostId }),
    createdAt: now,
    updatedAt: now,
  });

  return { requestId, status: 'queued' };
}

/**
 * Read one request owned by the caller. Returns `null` when the row is absent
 * or belongs to another user.
 *
 * The claim session id is removed. A stored session authenticates as a bearer
 * token, so the read path never returns it.
 */
export async function getEphemeralStart(
  ctx: QueryCtx,
  input: GetEphemeralStartInput
): Promise<EphemeralStartRecord | null> {
  const row = await ctx.db.get('chatroom_ephemeralStartRequests', input.requestId);
  if (row === null || row.userId !== input.userId) return null;
  return toStartRecord(row);
}
