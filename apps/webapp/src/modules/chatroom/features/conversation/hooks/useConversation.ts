'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { SessionWindow } from '@workspace/backend/src/domain/entities/conversation-session';
import { usePaginatedQuery, type PaginatedQueryReference } from 'convex/react';
import { useSessionId, useSessionQuery } from 'convex-helpers/react/sessions';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { shallowEqualRecord, structurallyEqual } from './stableIdentity';
import {
  getHandoffDurationsMs,
  getSlowHandoffThresholdMs,
  isSlowHandoffDuration,
} from '../../../timeline/handoffTiming';
import { mapMessageToTimelineEvent } from '../../../timeline/mapMessageToTimelineEvent';
import type { TimelineEvent } from '../../../timeline/types';
import type { Message } from '../../../types/message';
import { PRE_SESSION_PAGE_ID, type PageKind } from '../pageKind';

/** Convex pagination batch size. Not a domain page. */
const FETCH_BATCH_SIZE = 50;

type SelectedPageId = Id<'chatroom_messages'> | typeof PRE_SESSION_PAGE_ID | null;

/** Merge live tail messages into paginated results, deduping by id and sorting by time. */
function mergeMessagesById(base: Message[], extra: Message[]): Message[] {
  if (extra.length === 0) return base;
  const seen = new Set(base.map((m) => m._id));
  const merged = [...base];
  for (const m of extra) {
    if (!seen.has(m._id)) {
      seen.add(m._id);
      merged.push(m);
    }
  }
  merged.sort((a, b) => a._creationTime - b._creationTime);
  return merged;
}

/** Names the requested page while the session window is loading. */
function requestedPageKind(selectedPageId: SelectedPageId): PageKind {
  if (selectedPageId === null) return 'none';
  return selectedPageId === PRE_SESSION_PAGE_ID ? 'pre-session' : 'session';
}

/** Names the selected page once the session window has resolved. */
function resolvePageKind(
  selectedPageId: SelectedPageId,
  sessionWindow: SessionWindow | undefined
): PageKind {
  if (sessionWindow === undefined) return requestedPageKind(selectedPageId);
  if (!sessionWindow.hasTimelineMessages) return 'none';
  return resolvedPageKind(selectedPageId, sessionWindow);
}

/** Names a page when the timeline has at least one row. */
function resolvedPageKind(selectedPageId: SelectedPageId, sessionWindow: SessionWindow): PageKind {
  const wantsPreSession =
    selectedPageId === PRE_SESSION_PAGE_ID && sessionWindow.preSession !== null;
  if (wantsPreSession) return 'pre-session';
  // A markerless chatroom has rows and no selected session, so it is the pre-session page.
  return sessionWindow.selectedSessionId !== null ? 'session' : 'pre-session';
}

/** The page before the selected session page, including the pre-session page. */
function previousPageId(sessionWindow: SessionWindow): SelectedPageId {
  if (sessionWindow.prevSessionId !== null) return sessionWindow.prevSessionId;
  return sessionWindow.preSession !== null ? PRE_SESSION_PAGE_ID : null;
}

/** The page after the selected session or pre-session page, or `null` on the latest page. */
function nextPageId(
  pageKind: Exclude<PageKind, 'none'>,
  sessionWindow: SessionWindow
): SelectedPageId {
  const next =
    pageKind === 'pre-session'
      ? sessionWindow.preSession?.nextSessionId
      : sessionWindow.nextSessionId;
  return next ?? null;
}

/** True when the server no longer honours the selection, so the page returns to latest. */
function isStaleSelection(selectedPageId: SelectedPageId, sessionWindow: SessionWindow): boolean {
  if (selectedPageId === null) return false;
  if (selectedPageId === PRE_SESSION_PAGE_ID) return sessionWindow.preSession === null;
  return sessionWindow.selectedSessionId !== selectedPageId;
}

// fallow-ignore-next-line complexity
export function useConversation(chatroomId: string) {
  const typedChatroomId = chatroomId as Id<'chatroom_rooms'>;
  const [sessionId] = useSessionId();
  const [selectedPageId, setSelectedPageId] = useState<SelectedPageId>(null);

  const requestedSessionId =
    selectedPageId !== null && selectedPageId !== PRE_SESSION_PAGE_ID ? selectedPageId : null;

  // before/after are omitted: the window is the single selected page plus the
  // pre-session facts. `fallbackToLatest` resolves a lost selection server-side.
  const sessionWindow = useSessionQuery(
    api.conversation.listSessions,
    sessionId
      ? {
          chatroomId: typedChatroomId,
          fallbackToLatest: true,
          ...(requestedSessionId ? { selectedSessionMarkerId: requestedSessionId } : {}),
        }
      : 'skip'
  );

  const pageKind = resolvePageKind(selectedPageId, sessionWindow);
  const selectedSessionId = sessionWindow?.selectedSessionId ?? null;
  // The selected session marker row, or `null` when no session page is selected.
  // The page kind and the id stay in step, so no cast is needed to read the marker.
  const sessionMarkerId: Id<'chatroom_messages'> | null =
    pageKind === 'session' ? (selectedSessionId ?? requestedSessionId) : null;
  const pageId: SelectedPageId = pageKind === 'pre-session' ? PRE_SESSION_PAGE_ID : sessionMarkerId;
  const endExclusive =
    pageKind === 'pre-session'
      ? (sessionWindow?.preSession?.endExclusive ?? null)
      : pageKind === 'session'
        ? (sessionWindow?.sessions[0]?.endExclusive ?? null)
        : null;

  // Convex keys results by `(function, args)`, so a changed selection returns
  // `undefined` until that request's own result arrives. Once the server has
  // answered, a selection it did not honour means the requested page is gone
  // (deleted or no longer a session); select the latest page instead of
  // re-requesting the stale id on every later render.
  useEffect(() => {
    if (sessionWindow === undefined) return;
    if (isStaleSelection(selectedPageId, sessionWindow)) setSelectedPageId(null);
  }, [sessionWindow, selectedPageId]);

  // The open latest page has no derived end. Only it takes the snapshot bound;
  // a closed page is already bounded by its derived `endExclusive`.
  const isOpenPage = sessionWindow !== undefined && pageKind !== 'none' && endExclusive === null;

  // The chatroom's newest timeline row time. The open page freezes it as the
  // pagination snapshot bound so newer rows stay outside the batch range and
  // arrive through `subscribePageTail`.
  const latestTimelineCreationTime = useSessionQuery(
    api.conversation.getLatestTimelineCreationTime,
    sessionId && isOpenPage ? { chatroomId: typedChatroomId } : 'skip'
  );

  // Freeze the bound once per page selection. A later head value is ignored until
  // the selection changes. The write during render is idempotent per selection and
  // head value, like the identity-stabilisation refs below.
  const selectionKey = `${pageKind}:${pageId ?? ''}`;
  const boundRef = useRef<{ selectionKey: string; newestCreationTime: number | null }>({
    selectionKey: '',
    newestCreationTime: null,
  });
  if (boundRef.current.selectionKey !== selectionKey) {
    boundRef.current = { selectionKey, newestCreationTime: null };
  }
  if (
    isOpenPage &&
    boundRef.current.newestCreationTime === null &&
    typeof latestTimelineCreationTime === 'number'
  ) {
    boundRef.current = { selectionKey, newestCreationTime: latestTimelineCreationTime };
  }
  const newestCreationTime =
    isOpenPage && boundRef.current.selectionKey === selectionKey
      ? (boundRef.current.newestCreationTime ?? undefined)
      : undefined;
  const snapshotBoundReady = !isOpenPage || newestCreationTime !== undefined;

  // The page ids on each side of the selected page. No next page means the latest
  // page, so `hasNextPage` and `isOnLatestPage` cannot disagree.
  const prevPage = sessionWindow && pageKind === 'session' ? previousPageId(sessionWindow) : null;
  const nextPage =
    sessionWindow && pageKind !== 'none' ? nextPageId(pageKind, sessionWindow) : null;
  const hasPrevPage = prevPage !== null;
  const hasNextPage = nextPage !== null;
  const isOnLatestPage = nextPage === null;

  const goToPrevPage = useCallback(() => {
    if (prevPage) setSelectedPageId(prevPage);
  }, [prevPage]);

  const goToNextPage = useCallback(() => {
    if (nextPage) setSelectedPageId(nextPage);
  }, [nextPage]);

  const goToLatestPage = useCallback(() => setSelectedPageId(null), []);

  const sessionMessages = usePaginatedQuery(
    api.conversation.listSessionMessages as PaginatedQueryReference,
    sessionId && sessionMarkerId && sessionWindow !== undefined && snapshotBoundReady
      ? {
          chatroomId: typedChatroomId,
          sessionId,
          sessionMarkerId,
          endExclusive,
          newestFirst: true,
          ...(newestCreationTime !== undefined ? { newestCreationTime } : {}),
        }
      : 'skip',
    { initialNumItems: FETCH_BATCH_SIZE }
  );
  const preSessionMessages = usePaginatedQuery(
    api.conversation.listPreSessionMessages as PaginatedQueryReference,
    sessionId && pageKind === 'pre-session' && sessionWindow !== undefined && snapshotBoundReady
      ? {
          chatroomId: typedChatroomId,
          sessionId,
          endExclusive,
          newestFirst: true,
          ...(newestCreationTime !== undefined ? { newestCreationTime } : {}),
        }
      : 'skip',
    { initialNumItems: FETCH_BATCH_SIZE }
  );

  const active = pageKind === 'pre-session' ? preSessionMessages : sessionMessages;

  // Results are already canonical Message rows (wire projection), so no per-row mapping.
  // The only gap is the webapp's `backlogStatus` narrowing; the wire value is a task status.
  // `usePaginatedQuery` concatenates batches in load order; a newest-first read
  // loads the newest batch first and older batches after, so sort by time.
  const paginatedMessages = useMemo<Message[]>(() => {
    const rows = (active.results ?? []) as Message[];
    return [...rows].sort((a, b) => a._creationTime - b._creationTime);
  }, [active.results]);

  const isLoadingMore = pageKind !== 'none' && active.status === 'LoadingMore';
  const canLoadMore = pageKind !== 'none' && active.status === 'CanLoadMore';

  // The newest loaded paginated row bounds the live tail: only newer rows arrive from it.
  const newestPaginatedCreationTime = useMemo(() => {
    let newest = 0;
    for (const message of paginatedMessages) {
      if (message._creationTime > newest) newest = message._creationTime;
    }
    return newest;
  }, [paginatedMessages]);

  // The latest page receives live rows even while older batches remain unloaded
  // (PRD D4). A closed page never receives new rows, so the tail stays off.
  const hasLiveTail = pageKind !== 'none' && isOnLatestPage && paginatedMessages.length > 0;

  const tail = useSessionQuery(
    api.conversation.subscribePageTail,
    sessionId && pageId && hasLiveTail
      ? {
          chatroomId: typedChatroomId,
          afterCreationTime: newestPaginatedCreationTime,
          endExclusive,
        }
      : 'skip'
  );

  const tailMessages = useMemo<Message[]>(() => (tail ?? []) as Message[], [tail]);

  const mergedMessages = useMemo(
    () => mergeMessagesById(paginatedMessages, tailMessages),
    [paginatedMessages, tailMessages]
  );

  // Reuse the previous `Message` object whenever the served document is equal.
  // Convex rebuilds the whole document tree on each update, so without this every
  // row below receives a new object and `memo` never bails out (O(N) per update).
  //
  // This writes a ref during render. That is safe because the write is idempotent
  // for a given `mergedMessages` (same input → same cache) and a render React
  // discards only costs one extra stabilization pass on the next render.
  const stableMessagesRef = useRef<Map<string, Message>>(new Map());
  const messages = useMemo(() => {
    const previousById = stableMessagesRef.current;
    const nextById = new Map<string, Message>();
    const stabilized = mergedMessages.map((message) => {
      const previous = previousById.get(message._id);
      const stable = previous && structurallyEqual(previous, message) ? previous : message;
      nextById.set(message._id, stable);
      return stable;
    });
    // Cache only the ids present in this pass so it never grows unbounded.
    stableMessagesRef.current = nextById;
    return stabilized;
  }, [mergedMessages]);

  // Loading until the current page's first batch arrives. Convex resets the
  // paginated query to LoadingFirstPage synchronously when its args change, so
  // a stale page from the previous page is never shown during transitions.
  const isLoading =
    sessionWindow === undefined ||
    (pageKind !== 'none' &&
      (active.status === 'LoadingFirstPage' ||
        (active.status === 'LoadingMore' && paginatedMessages.length === 0)));

  // `handoffDurationMs` is derived from the last user message or handoff in the window,
  // so an event is keyed on both its message (now identity-stable) and the freshly
  // computed duration.
  // `handoffDurationSlow` depends on the whole window's duration distribution, so a
  // newly loaded message can recolor older rows.
  //
  // Like `stableMessagesRef`, this ref write happens during render. It is safe
  // because the write is idempotent per `messages`, and a discarded render only
  // costs one extra pass on the next render.
  const stableEventsRef = useRef<Map<string, TimelineEvent>>(new Map());
  const events: TimelineEvent[] = useMemo(() => {
    const previousById = stableEventsRef.current;
    const nextById = new Map<string, TimelineEvent>();
    const durations = getHandoffDurationsMs(messages);
    const slowThresholdMs = getSlowHandoffThresholdMs(durations);
    const stabilized = messages.map((message, index) => {
      const durationMs = durations[index];
      const next = mapMessageToTimelineEvent(
        message,
        durationMs,
        isSlowHandoffDuration(durationMs, slowThresholdMs)
      );
      const previous = previousById.get(next.id);
      const stable = previous && shallowEqualRecord(previous, next) ? previous : next;
      nextById.set(next.id, stable);
      return stable;
    });
    stableEventsRef.current = nextById;
    return stabilized;
  }, [messages]);

  // `usePaginatedQuery` allocates a fresh `loadMore` on every render, so keep the
  // latest one in a ref to expose a callback whose identity never changes.
  // `useLayoutEffect` keeps this ref current before the browser can paint or scroll.
  const paginatedLoadMoreRef = useRef(active.loadMore);
  useLayoutEffect(() => {
    paginatedLoadMoreRef.current = active.loadMore;
  }, [active.loadMore]);
  const loadMore = useCallback(() => paginatedLoadMoreRef.current(FETCH_BATCH_SIZE), []);

  return {
    events,
    messages,
    pageNav: sessionWindow,
    pageKind,
    isLoading,
    isLoadingMore,
    canLoadMore,
    loadMore,
    goToPrevPage,
    goToNextPage,
    goToLatestPage,
    hasPrevPage,
    hasNextPage,
    isOnLatestPage,
    pageId,
  };
}
