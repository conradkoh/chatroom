/**
 * Conversation Session — the read vocabulary for the session history tools.
 *
 * A conversation session is the timeline span that starts at a New Session
 * marker, inclusive, and ends immediately before the next marker. The session id
 * is the marker message `_id`; there is no session table and no session column.
 *
 * Session invariants:
 *
 * 1. Identity is the marker message `_id` (`isNewSessionMarker` is true).
 * 2. A session starts at its marker and covers
 *    `_creationTime ∈ [startedAt, endExclusive)` in `by_chatroom` order, where
 *    `endExclusive` is the next marker's `_creationTime`, or `null` for the open
 *    latest session.
 * 3. Session content is the rows in that range where `isTimelineMessageType`
 *    is true. `join` and `progress` rows are never content.
 * 4. Sessions are ordered by marker `_creationTime`, ascending, which is unique
 *    per chatroom (the same assumption pages use).
 * 5. Rows before the first marker belong to no session; the webapp groups them
 *    into one pre-session page. A queued message is not a marker until it is
 *    promoted to a `chatroom_messages` row.
 * 6. `messageCount` is the reported number of timeline rows,
 *    capped at {@link MAX_SESSION_MESSAGES}.
 *
 * Note: the harness `session` (the CLI auth session) is a different concept and
 * is carried by `SessionIdArg`, not by this entity.
 */

import type { Id } from '../../../convex/_generated/dataModel';

/** Ceiling for bounded downloads and reported counts. Complete downloads have no total cap. */
export const MAX_SESSION_MESSAGES = 5000;
/** Max before/after session span for listSessions. */
export const MAX_SESSION_SPAN = 50;
/** Preview cap; the page preview uses the same rule. */
const SESSION_PREVIEW_MAX_CHARS = 120;

/**
 * One row of the session list. The list reads no session rows, so the count is
 * absent; the CLI fetches it with `getSessionMessageCount` for each visible row.
 */
export interface SessionSummary {
  /** `_id` of the New Session marker message. The session id. */
  sessionId: Id<'chatroom_messages'>;
  /** Marker `_creationTime`. */
  startedAt: number;
  /** Next marker `_creationTime`; `null` = the open latest session. */
  endExclusive: number | null;
  /** Marker content, whitespace-collapsed and trimmed, first 120 chars. */
  contentPreview: string;
}

/** A session summary with its timeline message count. */
export interface SessionRef extends SessionSummary {
  /** Timeline rows in [startedAt, endExclusive), capped at MAX_SESSION_MESSAGES. */
  messageCount: number;
}

/** One session's timeline message count. */
export interface SessionMessageCount {
  /** Timeline rows in the session, capped at MAX_SESSION_MESSAGES. */
  messageCount: number;
  /** True when the session has more rows than MAX_SESSION_MESSAGES. */
  capped: boolean;
}

/**
 * The pre-session page: timeline rows before the first New Session marker.
 * Present on a session window only when such rows exist.
 */
export interface PreSessionSummary {
  /** First New Session marker `_creationTime`; `null` = no marker, so the page ends at the chatroom end. */
  endExclusive: number | null;
  /** First New Session marker `_id`; the session page after the pre-session page. `null` = no session exists. */
  nextSessionId: Id<'chatroom_messages'> | null;
}

/** Resolved session window around the selected session; ids are marker message `_id`s. */
export interface SessionWindow {
  sessions: SessionSummary[];
  selectedSessionId: Id<'chatroom_messages'> | null;
  /** Session immediately before `sessions[0]`. */
  prevSessionId: Id<'chatroom_messages'> | null;
  /** Session immediately after `sessions.at(-1)`. */
  nextSessionId: Id<'chatroom_messages'> | null;
  /** False only when the chatroom has no timeline row at all. */
  hasTimelineMessages: boolean;
  /** The pre-session page, or `null` when no timeline row precedes the first marker. */
  preSession: PreSessionSummary | null;
}

/** Clamps a before/after count to [0, MAX_SESSION_SPAN]. Non-finite input is treated as 0. */
export function clampSessionSpan(n: number | undefined): number {
  if (n === undefined || !Number.isFinite(n)) return 0;
  return Math.min(Math.max(Math.floor(n), 0), MAX_SESSION_SPAN);
}

/** Collapses whitespace, trims, and caps the marker content for a session row. */
export function toSessionPreview(content: string): string {
  return content.replace(/\s+/g, ' ').trim().slice(0, SESSION_PREVIEW_MAX_CHARS);
}
