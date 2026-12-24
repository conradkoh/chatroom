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

/** The page after the selected page, or `null` on the latest page. */
function nextPageId(pageKind: PageKind, sessionWindow: SessionWindow): SelectedPageId {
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
  const pageId: string | null =
    pageKind === 'pre-session'
      ? PRE_SESSION_PAGE_ID
      : pageKind === 'session'
        ? (selectedSessionId ?? requestedSessionId)
        : null;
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

  const hasPrevPage =
    sessionWindow !== undefined &&
    pageKind === 'session' &&
    (sessionWindow.prevSessionId !== null || sessionWindow.preSession !== null);
  const hasNextPage =
    sessionWindow !== undefined &&
    (pageKind === 'pre-session'
      ? sessionWindow.preSession?.nextSessionId != null
      : pageKind === 'session' && sessionWindow.nextSessionId !== null);
  const isOnLatestPage =
    sessionWindow === undefined || pageKind === 'none'
      ? true
      : pageKind === 'pre-session'
        ? sessionWindow.preSession?.nextSessionId == null
        : sessionWindow.nextSessionId === null;

  const goToPrevPage = useCallback(() => {
    if (!sessionWindow || pageKind !== 'session') return;
    const target = previousPageId(sessionWindow);
    if (target) setSelectedPageId(target);
  }, [sessionWindow, pageKind]);

  const goToNextPage = useCallback(() => {
    if (!sessionWindow) return;
    const target = nextPageId(pageKind, sessionWindow);
    if (target) setSelectedPageId(target);
  }, [sessionWindow, pageKind]);

  const goToLatestPage = useCallback(() => setSelectedPageId(null), []);

  const sessionMessages = usePaginatedQuery(
    api.conversation.listSessionMessages as PaginatedQueryReference,
    sessionId && pageKind === 'session' && pageId && sessionWindow !== undefined
      ? {
          chatroomId: typedChatroomId,
          sessionId,
          sessionMarkerId: pageId as Id<'chatroom_messages'>,
          endExclusive,
        }
      : 'skip',
    { initialNumItems: FETCH_BATCH_SIZE }
  );
  const preSessionMessages = usePaginatedQuery(
    api.conversation.listPreSessionMessages as PaginatedQueryReference,
    sessionId && pageKind === 'pre-session' && sessionWindow !== undefined
      ? { chatroomId: typedChatroomId, sessionId, endExclusive }
      : 'skip',
    { initialNumItems: FETCH_BATCH_SIZE }
  );

  const active = pageKind === 'pre-session' ? preSessionMessages : sessionMessages;

  // Results are already canonical Message rows (wire projection), so no per-row mapping.
  // The only gap is the webapp's `backlogStatus` narrowing; the wire value is a task status.
  const paginatedMessages = useMemo<Message[]>(
    () => (active.results ?? []) as Message[],
    [active.results]
  );

  const isLoadingMore = pageKind !== 'none' && active.status === 'LoadingMore';
  const canLoadMore = pageKind !== 'none' && active.status === 'CanLoadMore';
  // Only tail-subscribe when pagination exhausted (live updates only)
  const isPaginationExhausted = pageKind !== 'none' && active.status === 'Exhausted';

  const lastPaginatedCreationTime = useMemo(() => {
    const last = paginatedMessages.at(-1);
    return last ? last._creationTime : 0;
  }, [paginatedMessages]);

  const tail = useSessionQuery(
    api.conversation.subscribePageTail,
    sessionId && pageId && isPaginationExhausted
      ? {
          chatroomId: typedChatroomId,
          afterCreationTime: lastPaginatedCreationTime,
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
