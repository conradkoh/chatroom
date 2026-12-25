'use client';

// fallow-ignore-file complexity

import { ChevronDown } from 'lucide-react';
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
} from 'react';

import { ConversationJumpToTopButton } from './ConversationJumpToTopButton';
import { useJumpToTop } from './hooks/useJumpToTop';
import { TimelineEventRow } from '../../components/timeline/TimelineEventRow';
import {
  getTimelineVirtualRowZIndex,
  TIMELINE_SCROLL_CONTAINER,
  TIMELINE_SCROLL_CONTAINER_STYLE,
} from '../../components/timeline/timelineRowStyles';
import {
  JUMP_TO_NEW_MESSAGES_GAP_PX,
  JUMP_TO_NEW_MESSAGES_Z_INDEX,
} from '../../components/timeline/timelineVirtualizerConfig';
import {
  PromptAvailabilityProvider,
  usePromptAvailability,
} from '../../features/prompt-record/context/PromptAvailabilityContext';
import { isPromptRecordCandidate } from '../../features/prompt-record/lib/promptRecordCandidate';
import { useScrollController } from '../../hooks/useScrollController';
import type { TimelineEvent } from '../../timeline/types';

import { ChatroomLoader } from '@/components/ui/chatroom-loader';

const LOAD_MORE_THRESHOLD = 120;

/**
 * Memoized timeline row. Its props are only the event, its index and a primitive
 * availability flag, so an append (which leaves existing events and indexes
 * unchanged) re-renders only the new row.
 */
const ConversationRow = memo(function ConversationRow({
  event,
  index,
  chatroomId,
  promptRecordAvailable,
}: {
  event: TimelineEvent;
  index: number;
  chatroomId: string;
  promptRecordAvailable?: boolean | undefined;
}) {
  return (
    <div
      data-message-id={event.id}
      style={{ position: 'relative', zIndex: getTimelineVirtualRowZIndex(index) }}
    >
      <TimelineEventRow
        event={event}
        chatroomId={chatroomId}
        {...(promptRecordAvailable !== undefined ? { promptRecordAvailable } : {})}
      />
    </div>
  );
});

/**
 * Mounts the eligibility provider when **any** row could ever ask about a record.
 *
 * The gate is "any shape candidate", not "any user row": a page made only of agent rows must
 * still confirm the handoff whose details dialog asks for it (prd R1). Only the page-level
 * requests are restricted to user ids, so a team row is never requested before its dialog
 * opens. The static timeline harness (`src/app/test/timeline-handoff-collapse`) and the pinned
 * conversation-list fixtures render without a Convex provider, so an unconditional provider
 * would break them.
 *
 * `key={chatroomId}` makes a room change a remount, so an in-flight batch from the previous
 * room can never merge into the next room's availability set.
 */
function MaybePromptAvailability({
  chatroomId,
  mountProvider,
  children,
}: {
  chatroomId: string;
  mountProvider: boolean;
  /** Page-level request set, owned by `ConversationRows`; part of the mount contract. */
  candidateMessageIds: readonly string[];
  children: ReactNode;
}) {
  if (!mountProvider) return <>{children}</>;
  return (
    <PromptAvailabilityProvider key={chatroomId} chatroomId={chatroomId}>
      {children}
    </PromptAvailabilityProvider>
  );
}

function ConversationRows({
  events,
  chatroomId,
  candidateMessageIds,
}: {
  events: TimelineEvent[];
  chatroomId: string;
  candidateMessageIds: readonly string[];
}) {
  const { deliveredIds, requestDeliveredCheck } = usePromptAvailability();

  useEffect(() => {
    requestDeliveredCheck(candidateMessageIds);
  }, [candidateMessageIds, requestDeliveredCheck]);

  return (
    <>
      {events.map((event, index) => (
        <ConversationRow
          key={event.id}
          event={event}
          index={index}
          chatroomId={chatroomId}
          promptRecordAvailable={
            event.kind === 'user_message' ? deliveredIds.has(event.message._id) : undefined
          }
        />
      ))}
    </>
  );
}

export type ConversationMessageListProps = {
  events: TimelineEvent[];
  pageId: string | null;
  /** The addressed room; timeline rows need it to read their own records (documents). */
  chatroomId: string;
  canLoadMore?: boolean;
  isLoadingMore?: boolean;
  onLoadMore?: () => void;
} & (
  | {
      /** No user send is waiting for a pin. */
      pinToBottomPending?: false;
      onPinToBottomApplied?: never;
    }
  | {
      /** A user send waits for the feed to pin and snap to the bottom once. */
      pinToBottomPending: boolean;
      /** Clear the pending request after the feed has applied it. */
      onPinToBottomApplied: () => void;
    }
);

export function ConversationMessageList({
  events,
  pageId,
  chatroomId,
  canLoadMore,
  isLoadingMore,
  onLoadMore,
  pinToBottomPending = false,
  onPinToBottomApplied,
}: ConversationMessageListProps) {
  const { controller, isPinned, scrollToBottom } = useScrollController();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const prevScrollHeightRef = useRef(0);
  const prevEventCountRef = useRef(0);
  const wasLoadingMoreRef = useRef(false);

  useEffect(() => {
    wasLoadingMoreRef.current = !!isLoadingMore;
  }, [isLoadingMore]);

  const containerRefCallback = useCallback(
    (node: HTMLDivElement | null) => {
      containerRef.current = node;
      if (node) controller.current.attach(node);
      else controller.current.detach();
    },
    [controller]
  );

  const handleScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el || !canLoadMore || isLoadingMore || !onLoadMore) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < LOAD_MORE_THRESHOLD;
    if (nearBottom) onLoadMore();
  }, [canLoadMore, isLoadingMore, onLoadMore]);

  const {
    isVisible: isJumpToTopVisible,
    jumpToTop,
    pause: pauseJumpToTop,
    resume: resumeJumpToTop,
  } = useJumpToTop({
    containerRef,
    enabled: events.length > 0,
    resetKey: pageId,
  });

  // Page change → scroll to top + sync pin (dispatch scroll so controller unpins).
  // Layout timing keeps the reset and the send pin in one commit, before paint.
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    el.scrollTop = 0;
    el.dispatchEvent(new Event('scroll'));
    prevScrollHeightRef.current = el.scrollHeight;
    prevEventCountRef.current = events.length;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageId]);

  // Send-driven pin: a pending send pins the feed and snaps it to the bottom.
  // It returns early on the empty state so the request survives until rows exist.
  useLayoutEffect(() => {
    if (!pinToBottomPending || events.length === 0) return;
    controller.current.snapToBottom();
    onPinToBottomApplied?.();
  }, [pinToBottomPending, events.length, controller, onPinToBottomApplied]);

  // Tail follow when pinned + content grows at bottom
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const newScrollHeight = el.scrollHeight;
    const heightDiff = newScrollHeight - prevScrollHeightRef.current;
    const eventsAdded = events.length > prevEventCountRef.current;
    if (eventsAdded && heightDiff > 0 && prevScrollHeightRef.current > 0) {
      controller.current.onNewMessages(heightDiff, wasLoadingMoreRef.current, false);
    }
    prevScrollHeightRef.current = newScrollHeight;
    prevEventCountRef.current = events.length;
    // The effect keys on the length; `events` itself is not read here.
  }, [events.length, controller]);

  // Two answers from a single pass over the page: whether a provider is needed at all (any
  // shape candidate, so an agent-only page can still confirm the handoff its dialog opens —
  // prd R1), and which ids this page itself may ask about (user rows only; a team row is
  // requested by its own details dialog). `listDeliveredMessageIds` stays the authority.
  const { mountAvailability, userCandidateIds } = useMemo(() => {
    const userIds: string[] = [];
    let mountProvider = false;
    for (const event of events) {
      if (!isPromptRecordCandidate(event.message)) continue;
      mountProvider = true;
      if (event.kind === 'user_message') userIds.push(event.message._id);
    }
    return { mountAvailability: mountProvider, userCandidateIds: userIds };
  }, [events]);

  if (events.length === 0) {
    return (
      <div
        ref={containerRef}
        className={`flex-1 ${TIMELINE_SCROLL_CONTAINER} flex items-center justify-center text-chatroom-text-muted text-sm`}
        style={TIMELINE_SCROLL_CONTAINER_STYLE}
        data-testid="conversation-message-list"
      >
        No messages yet
      </div>
    );
  }

  return (
    <div className="relative flex-1 min-h-0 flex flex-col">
      <div
        ref={containerRefCallback}
        onScroll={handleScroll}
        tabIndex={-1}
        className={`relative z-0 flex-1 focus:outline-none ${TIMELINE_SCROLL_CONTAINER}`}
        style={TIMELINE_SCROLL_CONTAINER_STYLE}
        data-testid="conversation-message-list"
      >
        <MaybePromptAvailability
          chatroomId={chatroomId}
          mountProvider={mountAvailability}
          candidateMessageIds={userCandidateIds}
        >
          <ConversationRows
            events={events}
            chatroomId={chatroomId}
            candidateMessageIds={userCandidateIds}
          />
        </MaybePromptAvailability>
        {isLoadingMore && (
          <div className="py-2 flex justify-center" data-testid="conversation-loading-more">
            <ChatroomLoader size="sm" />
          </div>
        )}
      </div>

      {!isPinned && events.length > 0 && (
        <button
          type="button"
          onClick={scrollToBottom}
          style={{ bottom: JUMP_TO_NEW_MESSAGES_GAP_PX, zIndex: JUMP_TO_NEW_MESSAGES_Z_INDEX }}
          className="absolute left-1/2 -translate-x-1/2 flex items-center gap-1.5 px-3 py-1.5 bg-chatroom-accent text-chatroom-text-on-accent shadow-lg hover:bg-chatroom-accent/90 transition-all"
          aria-label="Jump to new messages"
          data-testid="conversation-jump-to-new-messages"
        >
          <ChevronDown size={16} />
          <span className="text-xs font-medium">Jump to new messages</span>
        </button>
      )}

      {isJumpToTopVisible && (
        <ConversationJumpToTopButton
          onClick={jumpToTop}
          onPause={pauseJumpToTop}
          onResume={resumeJumpToTop}
        />
      )}
    </div>
  );
}
