/**
 * Conversation Page — the only definition of what starts a page, plus the
 * page constants shared by the backend and CLI.
 *
 * Page invariants:
 *
 * 1. Identity is the start message `_id`. There is no page table or column.
 * 2. A page start satisfies {@link startsPage}: `senderRole === 'user'` and
 *    `type === 'message'`.
 * 3. A page covers `_creationTime ∈ [startedAt, endExclusive)` in `by_chatroom`
 *    order, where `endExclusive` is the next start's `_creationTime`, or `null`
 *    for the open latest page.
 * 4. Page content is the rows in that range where `isTimelineMessageType(type)`
 *    is true.
 * 5. Pages are contiguous, non-overlapping, and ordered by `_creationTime`.
 *    Rows before the first start belong to no page.
 * 6. `prevPageId` / `nextPageId` are the adjacent starts.
 * 7. A queued user message is not a start until it is promoted to a row.
 * 8. `_creationTime` is unique per chatroom (existing assumption).
 *
 * Note: Convex pagination's `page` field is a fetch batch, not a domain page.
 */

import type { Message } from './message';
import type { Id } from '../../../convex/_generated/dataModel';

export const PAGE_START_SENDER_ROLE = 'user' as const;
export const PAGE_START_TYPE = 'message' as const;
export const PAGE_PREVIEW_MAX_CHARS = 120;
/** Max before/after page span for listPages. */
// fallow-ignore-next-line unused-export
export const MAX_PAGE_SPAN = 50;

/**
 * Exact match, so it agrees with the equality prefix of
 * `by_chatroom_senderRole_type_createdAt`.
 */
export function startsPage(m: Pick<Message, 'senderRole' | 'type'>): boolean {
  return m.senderRole === PAGE_START_SENDER_ROLE && m.type === PAGE_START_TYPE;
}

/**
 * True when a message row carries the durable New Session marker.
 *
 * Absence means `continue`. A marker must also start a page, so a non-page-start
 * row that carries the field cannot become a session boundary. The page
 * projection and the history download share this one predicate.
 */
export function isNewSessionMarker(
  m: Pick<Message, 'startInNewSession' | 'senderRole' | 'type'>
): boolean {
  return m.startInNewSession === true && startsPage(m);
}

/** Clamps a before/after count to [0, MAX_PAGE_SPAN]. Non-finite input is treated as 0. */
export function clampPageSpan(n: number | undefined): number {
  if (n === undefined || !Number.isFinite(n)) return 0;
  return Math.min(Math.max(Math.floor(n), 0), MAX_PAGE_SPAN);
}

export interface PageRef {
  /** `_id` of the start message. */
  pageId: string;
  /** Start message `_creationTime`. */
  startedAt: number;
  /** Next start's `_creationTime`; `null` = open latest page. */
  endExclusive: number | null;
  /** First `PAGE_PREVIEW_MAX_CHARS` characters of the start content. */
  contentPreview: string;
  /**
   * Present only when the caller asks for markers. True when the start message
   * row carries the New Session marker (`startInNewSession === true`).
   */
  startsNewSession?: boolean | undefined;
}

/** Resolved page window around the selected page; ids are start message `_id`s. */
export interface PageWindow {
  pages: PageRef[];
  selectedPageId: Id<'chatroom_messages'> | null;
  /** Page immediately before `pages[0]`. */
  prevPageId: Id<'chatroom_messages'> | null;
  /** Page immediately after `pages.at(-1)`. */
  nextPageId: Id<'chatroom_messages'> | null;
}
