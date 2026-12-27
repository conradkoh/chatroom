import { ConvexError } from 'convex/values';

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { QueryCtx } from '../../../../convex/_generated/server';
import {
  isNewSessionMarker,
  PAGE_START_SENDER_ROLE,
  PAGE_START_TYPE,
} from '../../entities/conversation-page';
import {
  MAX_SESSION_MESSAGES,
  toSessionPreview,
  type PreSessionSummary,
  type SessionMessageCount,
  type SessionSummary,
  type SessionWindow,
} from '../../entities/conversation-session';
import { NON_TIMELINE_MESSAGE_TYPES } from '../../entities/message';

/**
 * Returns the New Session marker row for `sessionMarkerId`.
 *
 * Throws `SESSION_NOT_FOUND` for a missing row, a deleted row, or a row in
 * another chatroom, so a caller cannot tell whether a foreign id exists. Throws
 * `NOT_A_SESSION_START` for a row in this chatroom that is not a marker.
 */
export async function getSessionMarkerOrThrow(
  ctx: QueryCtx,
  chatroomId: Id<'chatroom_rooms'>,
  sessionMarkerId: Id<'chatroom_messages'>
): Promise<Doc<'chatroom_messages'>> {
  const row = await ctx.db.get('chatroom_messages', sessionMarkerId);
  if (!row || row.chatroomId !== chatroomId) {
    throw new ConvexError({
      code: 'SESSION_NOT_FOUND',
      message: 'Conversation session not found',
    });
  }
  if (!isNewSessionMarker(row)) {
    throw new ConvexError({
      code: 'NOT_A_SESSION_START',
      message: 'Message is not a New Session marker, so earlier messages are not in a session',
    });
  }
  return row;
}

/**
 * Returns the New Session marker row for `sessionMarkerId` in this chatroom, or
 * `null` when the row is missing, in another chatroom, or not a marker.
 */
async function findSessionMarkerOrNull(
  ctx: Pick<QueryCtx, 'db'>,
  chatroomId: Id<'chatroom_rooms'>,
  sessionMarkerId: Id<'chatroom_messages'>
): Promise<Doc<'chatroom_messages'> | null> {
  const row = await ctx.db.get('chatroom_messages', sessionMarkerId);
  if (!row || row.chatroomId !== chatroomId || !isNewSessionMarker(row)) return null;
  return row;
}

/**
 * Reads up to `take` markers on one side of `bound.time`, in time order.
 *
 * The index equality selects candidate rows. The page-start filter keeps the
 * take to real marker rows, so a stray row with the field cannot shorten the
 * window. `isNewSessionMarker` stays the rule and re-checks every row.
 */
async function readMarkers(
  ctx: Pick<QueryCtx, 'db'>,
  chatroomId: Id<'chatroom_rooms'>,
  bound: { op: 'lt' | 'lte' | 'gt'; time: number } | null,
  order: 'asc' | 'desc',
  take: number
): Promise<Doc<'chatroom_messages'>[]> {
  const rows = await ctx.db
    .query('chatroom_messages')
    .withIndex('by_chatroom_startInNewSession', (q) => {
      const prefix = q.eq('chatroomId', chatroomId).eq('startInNewSession', true);
      if (!bound) return prefix;
      if (bound.op === 'lte') return prefix.lte('_creationTime', bound.time);
      return bound.op === 'lt'
        ? prefix.lt('_creationTime', bound.time)
        : prefix.gt('_creationTime', bound.time);
    })
    .filter((q) =>
      q.and(
        q.eq(q.field('senderRole'), PAGE_START_SENDER_ROLE),
        q.eq(q.field('type'), PAGE_START_TYPE)
      )
    )
    .order(order)
    .take(take);
  return rows.filter(isNewSessionMarker);
}

/** The earliest New Session marker in the chatroom, or `null` when the chatroom has no marker. */
export async function findFirstMarker(
  ctx: Pick<QueryCtx, 'db'>,
  chatroomId: Id<'chatroom_rooms'>
): Promise<Doc<'chatroom_messages'> | null> {
  const rows = await readMarkers(ctx, chatroomId, null, 'asc', 1);
  return rows[0] ?? null;
}

/** Resolve temporal context without storing a message-to-session association. */
export async function resolveMessageSessionId(
  ctx: Pick<QueryCtx, 'db'>,
  message: Pick<Doc<'chatroom_messages'>, 'chatroomId' | '_creationTime'>
): Promise<Id<'chatroom_messages'> | null> {
  const markers = await readMarkers(
    ctx,
    message.chatroomId,
    { op: 'lte', time: message._creationTime },
    'desc',
    1
  );
  return markers[0]?._id ?? null;
}

/** The latest marker in the chatroom, or null when the chatroom has none. */
async function findLatestMarker(
  ctx: QueryCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<Doc<'chatroom_messages'> | null> {
  const rows = await ctx.db
    .query('chatroom_messages')
    .withIndex('by_chatroom_startInNewSession', (q) =>
      q.eq('chatroomId', chatroomId).eq('startInNewSession', true)
    )
    .filter((q) =>
      q.and(
        q.eq(q.field('senderRole'), PAGE_START_SENDER_ROLE),
        q.eq(q.field('type'), PAGE_START_TYPE)
      )
    )
    .order('desc')
    .take(1);
  return rows.find(isNewSessionMarker) ?? null;
}

/**
 * The `_creationTime` of the first marker after `startedAt`, or null when this is
 * the open latest session.
 *
 * The backend derives every session end from this read, so a caller cannot
 * widen a session range.
 */
export async function findSessionEndExclusive(
  ctx: QueryCtx,
  chatroomId: Id<'chatroom_rooms'>,
  startedAt: number
): Promise<number | null> {
  const newer = await readMarkers(ctx, chatroomId, { op: 'gt', time: startedAt }, 'asc', 1);
  return newer[0]?._creationTime ?? null;
}

/**
 * Narrows a server-derived end boundary with a caller-supplied one.
 * A caller can narrow the range but never widen it, and `null` cannot open a
 * closed range.
 */
export function narrowEndExclusive(
  derivedEndExclusive: number | null,
  suppliedEndExclusive: number | null
): number | null {
  if (derivedEndExclusive === null) return suppliedEndExclusive;
  if (suppliedEndExclusive === null) return derivedEndExclusive;
  return Math.min(suppliedEndExclusive, derivedEndExclusive);
}

type TimelineUpperBound = { time: number; inclusive: boolean };

/** The exclusive bound of `endExclusive`, or `null` when the page is open. */
function endExclusiveBound(endExclusive: number | null): TimelineUpperBound | null {
  return endExclusive === null ? null : { time: endExclusive, inclusive: false };
}

/** The inclusive snapshot bound, or `null` when the caller sent none. */
function snapshotBound(newestCreationTime: number | null): TimelineUpperBound | null {
  return newestCreationTime === null ? null : { time: newestCreationTime, inclusive: true };
}

/**
 * The tighter upper bound of the page end (exclusive) and the snapshot bound
 * (inclusive). `endExclusive` wins a tie so a next-session marker stays out.
 */
export function resolveTimelineUpperBound(
  endExclusive: number | null,
  newestCreationTime: number | null
): TimelineUpperBound | null {
  const end = endExclusiveBound(endExclusive);
  const snapshot = snapshotBound(newestCreationTime);
  if (end === null) return snapshot;
  if (snapshot === null) return end;
  return snapshot.time < end.time ? snapshot : end;
}

/** The first or last timeline row in `_creationTime` order, or `null` when none exists. */
async function findEdgeTimelineMessage(
  ctx: Pick<QueryCtx, 'db'>,
  chatroomId: Id<'chatroom_rooms'>,
  order: 'asc' | 'desc'
): Promise<Doc<'chatroom_messages'> | null> {
  const rows = await ctx.db
    .query('chatroom_messages')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
    .filter((q) => q.and(...NON_TIMELINE_MESSAGE_TYPES.map((t) => q.neq(q.field('type'), t))))
    .order(order)
    .take(1);
  return rows[0] ?? null;
}

/** The earliest timeline row in the chatroom, or `null` when none exists. */
async function findEarliestTimelineMessage(
  ctx: Pick<QueryCtx, 'db'>,
  chatroomId: Id<'chatroom_rooms'>
): Promise<Doc<'chatroom_messages'> | null> {
  return await findEdgeTimelineMessage(ctx, chatroomId, 'asc');
}

/** The chatroom's newest timeline row, or `null` when none exists. */
export async function findNewestTimelineMessage(
  ctx: Pick<QueryCtx, 'db'>,
  chatroomId: Id<'chatroom_rooms'>
): Promise<Doc<'chatroom_messages'> | null> {
  return await findEdgeTimelineMessage(ctx, chatroomId, 'desc');
}

/** Resolves the chatroom-level empty and pre-session facts with two one-row index reads. */
async function resolvePreSessionState(
  ctx: Pick<QueryCtx, 'db'>,
  chatroomId: Id<'chatroom_rooms'>
): Promise<{ hasTimelineMessages: boolean; preSession: PreSessionSummary | null }> {
  const [earliest, firstMarker] = await Promise.all([
    findEarliestTimelineMessage(ctx, chatroomId),
    findFirstMarker(ctx, chatroomId),
  ]);
  if (earliest === null) return { hasTimelineMessages: false, preSession: null };
  return {
    hasTimelineMessages: true,
    preSession: hasRowsBeforeFirstMarker(earliest, firstMarker)
      ? toPreSessionSummary(firstMarker)
      : null,
  };
}

/** True when the earliest timeline row sits before the first marker, or no marker exists. */
function hasRowsBeforeFirstMarker(
  earliest: Doc<'chatroom_messages'>,
  firstMarker: Doc<'chatroom_messages'> | null
): boolean {
  return firstMarker === null || earliest._creationTime < firstMarker._creationTime;
}

/** The pre-session boundary and next session id derived from the first marker. */
function toPreSessionSummary(firstMarker: Doc<'chatroom_messages'> | null): PreSessionSummary {
  if (firstMarker === null) return { endExclusive: null, nextSessionId: null };
  return { endExclusive: firstMarker._creationTime, nextSessionId: firstMarker._id };
}

/**
 * Counts the timeline rows in `[startedAt, endExclusive)`, capped at
 * `MAX_SESSION_MESSAGES`. It reads one extra row only to report that the cap
 * hides more rows. The cap applies to bounded downloads and reported counts,
 * not to complete downloads.
 */
async function countSessionMessages(
  ctx: QueryCtx,
  chatroomId: Id<'chatroom_rooms'>,
  startedAt: number,
  endExclusive: number | null
): Promise<SessionMessageCount> {
  const rows = await ctx.db
    .query('chatroom_messages')
    .withIndex('by_chatroom', (q) => {
      const range = q.eq('chatroomId', chatroomId).gte('_creationTime', startedAt);
      return endExclusive === null ? range : range.lt('_creationTime', endExclusive);
    })
    .filter((q) => q.and(...NON_TIMELINE_MESSAGE_TYPES.map((t) => q.neq(q.field('type'), t))))
    .take(MAX_SESSION_MESSAGES + 1);
  return {
    messageCount: Math.min(rows.length, MAX_SESSION_MESSAGES),
    capped: rows.length > MAX_SESSION_MESSAGES,
  };
}

/**
 * Counts one session's timeline rows.
 *
 * This is a separate query so a session list never reads the full row range of
 * every visible session in one execution. The CLI calls it once per visible row.
 * Throws the same codes as `getSessionMarkerOrThrow`.
 */
export async function resolveSessionMessageCount(
  ctx: QueryCtx,
  chatroomId: Id<'chatroom_rooms'>,
  sessionMarkerId: Id<'chatroom_messages'>
): Promise<SessionMessageCount> {
  const marker = await getSessionMarkerOrThrow(ctx, chatroomId, sessionMarkerId);
  const endExclusive = await findSessionEndExclusive(ctx, chatroomId, marker._creationTime);
  return await countSessionMessages(ctx, chatroomId, marker._creationTime, endExclusive);
}

/**
 * Resolves a contiguous window of sessions around the selected session,
 * ascending by marker time.
 *
 * Reads only marker rows through `by_chatroom_startInNewSession`: the requested
 * marker when a selection is given, the latest marker otherwise, and two index
 * takes (`before + 1` older, `after + 1` newer) for the edges. It reads no
 * session rows; counts come from `resolveSessionMessageCount`.
 */
// fallow-ignore-next-line complexity
export async function resolveSessionWindow(
  ctx: QueryCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    selectedSessionMarkerId?: Id<'chatroom_messages'> | undefined;
    before: number;
    after: number;
    fallbackToLatest?: boolean | undefined;
  }
): Promise<SessionWindow> {
  const { chatroomId, before, after } = args;

  const [selected, chatroomState] = await Promise.all([
    resolveSelectedMarker(
      ctx,
      chatroomId,
      args.selectedSessionMarkerId,
      args.fallbackToLatest ?? false
    ),
    resolvePreSessionState(ctx, chatroomId),
  ]);

  if (!selected) {
    return {
      sessions: [],
      selectedSessionId: null,
      prevSessionId: null,
      nextSessionId: null,
      hasTimelineMessages: chatroomState.hasTimelineMessages,
      preSession: chatroomState.preSession,
    };
  }

  const [older, newer] = await Promise.all([
    readMarkers(ctx, chatroomId, { op: 'lt', time: selected._creationTime }, 'desc', before + 1),
    readMarkers(ctx, chatroomId, { op: 'gt', time: selected._creationTime }, 'asc', after + 1),
  ]);

  const chain = [...older.slice(0, before).reverse(), selected, ...newer.slice(0, after)];
  const boundary = newer[after]?._creationTime ?? null;

  return {
    sessions: toSessionSummaries(chain, boundary),
    selectedSessionId: selected._id,
    prevSessionId: older[before]?._id ?? null,
    nextSessionId: newer[after]?._id ?? null,
    hasTimelineMessages: true,
    preSession: chatroomState.preSession,
  };
}

/** The requested marker, or the latest marker when no selection is given. */
async function resolveSelectedMarker(
  ctx: QueryCtx,
  chatroomId: Id<'chatroom_rooms'>,
  selectedSessionMarkerId: Id<'chatroom_messages'> | undefined,
  fallbackToLatest: boolean
): Promise<Doc<'chatroom_messages'> | null> {
  if (!selectedSessionMarkerId) return await findLatestMarker(ctx, chatroomId);
  if (!fallbackToLatest) {
    return await getSessionMarkerOrThrow(ctx, chatroomId, selectedSessionMarkerId);
  }
  const marker = await findSessionMarkerOrNull(ctx, chatroomId, selectedSessionMarkerId);
  return marker ?? (await findLatestMarker(ctx, chatroomId));
}

/** Maps an ascending marker chain to summaries, each ending where the next begins. */
function toSessionSummaries(
  chain: Doc<'chatroom_messages'>[],
  chainBoundary: number | null
): SessionSummary[] {
  return chain.map((marker, index) => ({
    sessionId: marker._id,
    startedAt: marker._creationTime,
    endExclusive: chain[index + 1]?._creationTime ?? chainBoundary,
    contentPreview: toSessionPreview(marker.content),
  }));
}
