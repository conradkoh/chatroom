import { paginationOptsValidator, type PaginationOptions } from 'convex/server';
import { v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import type { Id } from './_generated/dataModel';
import { query } from './_generated/server';
import type { QueryCtx } from './_generated/server';
import { requireChatroomAccess } from './auth/chatroomAccess';
import { clampPageSpan } from '../src/domain/entities/conversation-page';
import { clampSessionSpan } from '../src/domain/entities/conversation-session';
import { NON_TIMELINE_MESSAGE_TYPES } from '../src/domain/entities/message';
import { requireAvailableBacklogChatroom } from '../src/domain/usecase/backlog/resolve-backlog-chatroom';
import {
  getPageStartOrNull,
  resolvePageWindow,
} from '../src/domain/usecase/conversation/resolve-page-window';
import {
  findFirstMarker,
  findNewestTimelineMessage,
  findSessionEndExclusive,
  getSessionMarkerOrThrow,
  narrowEndExclusive,
  resolveSessionMessageCount,
  resolveSessionWindow,
  resolveTimelineUpperBound,
} from '../src/domain/usecase/conversation/resolve-session-window';
import { enrichMessages } from '../src/domain/usecase/message/enrich-messages';

/** Max rows returned by the reactive tail. */
const MAX_PAGE_TAIL_LIMIT = 100;

/**
 * Reads one timeline batch in `[startedAt, endExclusive)` or `[startedAt,
 * newestCreationTime]`. `order: 'desc'` selects batches newest-first and
 * reverses each batch to chronological order before enrichment.
 *
 * `listPageMessages`, `listSessionMessages` and `listPreSessionMessages` share
 * this read, so their range, timeline filter, order and enrichment cannot drift.
 */
async function readTimelineBatch(
  ctx: QueryCtx,
  args: {
    sessionId: string;
    chatroomId: Id<'chatroom_rooms'>;
    /** Inclusive lower bound. `null` reads from the start of the chatroom. */
    startedAt: number | null;
    endExclusive: number | null;
    /** Inclusive upper snapshot bound. `null` uses only `endExclusive`. */
    newestCreationTime: number | null;
    order: 'asc' | 'desc';
    paginationOpts: PaginationOptions;
    includeDocumentBodies: boolean;
  }
) {
  const upper = resolveTimelineUpperBound(args.endExclusive, args.newestCreationTime);
  const result = await ctx.db
    .query('chatroom_messages')
    .withIndex('by_chatroom', (q) => {
      const base = q.eq('chatroomId', args.chatroomId);
      const fromStart = args.startedAt === null ? base : base.gte('_creationTime', args.startedAt);
      if (upper === null) return fromStart;
      return upper.op === 'lte'
        ? fromStart.lte('_creationTime', upper.time)
        : fromStart.lt('_creationTime', upper.time);
    })
    .filter((q) => q.and(...NON_TIMELINE_MESSAGE_TYPES.map((t) => q.neq(q.field('type'), t))))
    .order(args.order)
    .paginate(args.paginationOpts);
  const rows = args.order === 'desc' ? [...result.page].reverse() : result.page;
  const hasBacklogReferences = rows.some((message) => message.attachedBacklogItemIds?.length);
  const backlogChatroomId = hasBacklogReferences
    ? (await requireAvailableBacklogChatroom(ctx, args.sessionId, args.chatroomId)).chatroomId
    : undefined;
  return {
    ...result,
    page: await enrichMessages(ctx, rows, {
      documents: args.includeDocumentBodies,
      backlogChatroomId,
    }),
  };
}

/**
 * Pages (start messages) before and after the selected one, with ids and previews.
 *
 * @deprecated Deprecated for new agent and CLI use. Older published CLI versions still
 * call this query. New agent and CLI code must use `listSessions` and
 * `listSessionMessages`. Remove this query after the team confirms that older CLI
 * versions no longer need it.
 */
export const listPages = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    pageId: v.optional(v.id('chatroom_messages')),
    before: v.optional(v.number()),
    after: v.optional(v.number()),
    /** Optional: resolve whether each page starts a new session. */
    includeNewSessionMarkers: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    return resolvePageWindow(ctx, {
      chatroomId: args.chatroomId,
      pageId: args.pageId,
      before: clampPageSpan(args.before),
      after: clampPageSpan(args.after),
      includeNewSessionMarkers: args.includeNewSessionMarkers ?? false,
    });
  },
});

/**
 * Timeline messages of one page, paginated ascending. `endExclusive: null` means the
 * open latest page.
 *
 * @deprecated Deprecated for new agent and CLI use. Older published CLI versions still
 * call this query. New agent and CLI code must use `listSessions` and
 * `listSessionMessages`. Remove this query after the team confirms that older CLI
 * versions no longer need it.
 */
export const listPageMessages = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    pageId: v.id('chatroom_messages'),
    endExclusive: v.optional(v.union(v.number(), v.null())),
    paginationOpts: paginationOptsValidator,
    /**
     * Agent history surfaces only (`chatroom messages download`): resolve each
     * document row's pinned body excerpt. The webapp omits it, so its reactive page
     * payload and read set do not grow.
     */
    includeDocumentBodies: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    const start = await getPageStartOrNull(ctx, args.chatroomId, args.pageId);
    if (!start) return { page: [], isDone: true, continueCursor: '' };
    return readTimelineBatch(ctx, {
      sessionId: args.sessionId,
      chatroomId: args.chatroomId,
      startedAt: start._creationTime,
      endExclusive: args.endExclusive ?? null,
      newestCreationTime: null,
      order: 'asc',
      paginationOpts: args.paginationOpts,
      includeDocumentBodies: args.includeDocumentBodies ?? false,
    });
  },
});

/**
 * Conversation sessions around the selected one, ascending by marker time.
 *
 * The session id is the New Session marker message `_id`. Omit
 * `selectedSessionMarkerId` to centre the window on the latest session. Each
 * session reports its marker time, the next marker time (or `null` for the open
 * latest session) and a preview. It reports no message count: call
 * `getSessionMessageCount` once per visible row, so one query never reads the
 * row range of every visible session. `preSession` describes the timeline rows
 * before the first marker.
 */
export const listSessions = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    selectedSessionMarkerId: v.optional(v.id('chatroom_messages')),
    before: v.optional(v.number()),
    after: v.optional(v.number()),
    /**
     * When true, a `selectedSessionMarkerId` that is missing, in another
     * chatroom, or not a New Session marker resolves the latest session instead
     * of throwing SESSION_NOT_FOUND or NOT_A_SESSION_START. The webapp passes
     * true; the CLI omits it to keep its error mapping.
     */
    fallbackToLatest: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    return resolveSessionWindow(ctx, {
      chatroomId: args.chatroomId,
      selectedSessionMarkerId: args.selectedSessionMarkerId,
      before: clampSessionSpan(args.before),
      after: clampSessionSpan(args.after),
      fallbackToLatest: args.fallbackToLatest ?? false,
    });
  },
});

/**
 * The timeline message count for one conversation session.
 *
 * Reads one session's row range, so the session list can call it once per
 * visible row without one query reading every visible session. The `capped`
 * flag is true when the session holds more than `MAX_SESSION_MESSAGES` rows.
 */
export const getSessionMessageCount = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    sessionMarkerId: v.id('chatroom_messages'),
  },
  handler: async (ctx, args) => {
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    return resolveSessionMessageCount(ctx, args.chatroomId, args.sessionMarkerId);
  },
});

/**
 * The `_creationTime` of the chatroom's newest timeline row, or `null` when the
 * chatroom has no timeline row. The webapp captures this value on page
 * selection and passes it as `newestCreationTime` to a newest-first read.
 */
export const getLatestTimelineCreationTime = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
  },
  handler: async (ctx, args) => {
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    const row = await findNewestTimelineMessage(ctx, args.chatroomId);
    return row?._creationTime ?? null;
  },
});

/**
 * Timeline messages of one conversation session, paginated.
 *
 * `sessionMarkerId` must be a New Session marker in this chatroom; otherwise the
 * query rejects with `SESSION_NOT_FOUND` or `NOT_A_SESSION_START`. The range
 * starts at the marker row, inclusive. The backend derives the end from the next
 * marker, so a caller cannot read past the session or widen it with `null`. A
 * supplied `endExclusive` may narrow the range but never extend it.
 *
 * Omit `newestFirst` for ascending pages (the CLI and agent history). When
 * `newestFirst` is true, batches start at the newest row and walk downward,
 * and each batch stays chronological. A `continueCursor` from a newest-first
 * call must return with the same `newestFirst` and `newestCreationTime`;
 * Convex rejects a cursor from a different query or range.
 *
 * `newestCreationTime` is an inclusive upper snapshot bound. The query uses the
 * tighter of it and `endExclusive`, and a tie keeps `endExclusive` so a
 * next-session marker stays out. It never widens a closed session.
 */
export const listSessionMessages = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    sessionMarkerId: v.id('chatroom_messages'),
    endExclusive: v.union(v.number(), v.null()),
    paginationOpts: paginationOptsValidator,
    /** Agent history surfaces only: resolve each document row's pinned body excerpt. */
    includeDocumentBodies: v.optional(v.boolean()),
    /** True: batches start at the newest row, chronological within each batch. */
    newestFirst: v.optional(v.boolean()),
    /** Inclusive upper snapshot bound; tighter of it and `endExclusive`. */
    newestCreationTime: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    const marker = await getSessionMarkerOrThrow(ctx, args.chatroomId, args.sessionMarkerId);
    // The next marker owns the session end. The backend never trusts a wider
    // caller boundary: a supplied value can only narrow the range, and `null`
    // cannot open a closed session.
    const derivedEndExclusive = await findSessionEndExclusive(
      ctx,
      args.chatroomId,
      marker._creationTime
    );
    return readTimelineBatch(ctx, {
      sessionId: args.sessionId,
      chatroomId: args.chatroomId,
      startedAt: marker._creationTime,
      endExclusive: narrowEndExclusive(derivedEndExclusive, args.endExclusive),
      newestCreationTime: args.newestCreationTime ?? null,
      order: args.newestFirst ? 'desc' : 'asc',
      paginationOpts: args.paginationOpts,
      includeDocumentBodies: args.includeDocumentBodies ?? false,
    });
  },
});

/**
 * Timeline messages of the pre-session page, paginated.
 *
 * The range is every timeline row before the first New Session marker, or every
 * timeline row when the chatroom has no marker. The backend derives the end
 * from the first marker, so a caller cannot read into a session. A supplied
 * `endExclusive` may narrow the range but never extend it, and `null` cannot
 * open a closed pre-session range.
 *
 * Omit `newestFirst` for ascending pages. When `newestFirst` is true, batches
 * start at the newest row and walk downward, and each batch stays chronological.
 * A `continueCursor` from a newest-first call must return with the same
 * `newestFirst` and `newestCreationTime`; Convex rejects a cursor from a
 * different query or range.
 *
 * `newestCreationTime` is an inclusive upper snapshot bound. The query uses the
 * tighter of it and `endExclusive`, and a tie keeps `endExclusive` so the first
 * marker stays out. It never widens a closed pre-session range.
 */
export const listPreSessionMessages = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    endExclusive: v.union(v.number(), v.null()),
    paginationOpts: paginationOptsValidator,
    /** True: batches start at the newest row, chronological within each batch. */
    newestFirst: v.optional(v.boolean()),
    /** Inclusive upper snapshot bound; tighter of it and `endExclusive`. */
    newestCreationTime: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    const firstMarker = await findFirstMarker(ctx, args.chatroomId);
    const derivedEndExclusive = firstMarker === null ? null : firstMarker._creationTime;
    return readTimelineBatch(ctx, {
      sessionId: args.sessionId,
      chatroomId: args.chatroomId,
      startedAt: null,
      endExclusive: narrowEndExclusive(derivedEndExclusive, args.endExclusive),
      newestCreationTime: args.newestCreationTime ?? null,
      order: args.newestFirst ? 'desc' : 'asc',
      paginationOpts: args.paginationOpts,
      includeDocumentBodies: false,
    });
  },
});

/**
 * Reactive tail after the last loaded row, bounded by the page's `endExclusive`.
 * It serves a user-message page, a session page and the pre-session page. Null
 * when empty.
 */
export const subscribePageTail = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    afterCreationTime: v.number(),
    endExclusive: v.union(v.number(), v.null()),
  },
  handler: async (ctx, args) => {
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    const rows = await ctx.db
      .query('chatroom_messages')
      .withIndex('by_chatroom', (q) => {
        const range = q
          .eq('chatroomId', args.chatroomId)
          .gt('_creationTime', args.afterCreationTime);
        return args.endExclusive === null ? range : range.lt('_creationTime', args.endExclusive);
      })
      .filter((q) => q.and(...NON_TIMELINE_MESSAGE_TYPES.map((t) => q.neq(q.field('type'), t))))
      .order('asc')
      .take(MAX_PAGE_TAIL_LIMIT);
    if (rows.length === 0) return null;
    const backlogChatroomId = rows.some((message) => message.attachedBacklogItemIds?.length)
      ? (await requireAvailableBacklogChatroom(ctx, args.sessionId, args.chatroomId)).chatroomId
      : undefined;
    return enrichMessages(ctx, rows, { backlogChatroomId });
  },
});
