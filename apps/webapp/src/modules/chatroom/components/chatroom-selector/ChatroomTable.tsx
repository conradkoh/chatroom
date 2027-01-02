'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionMutation } from 'convex-helpers/react/sessions';
// fallow-ignore-next-line code-duplication
import React, { memo, useCallback, useMemo, useRef, useState, type RefObject } from 'react';

import { ChatroomActionsMenu } from './ChatroomActionsMenu';
import { ChatroomFavoriteButton } from './ChatroomFavoriteButton';
import {
  isChatroomShownInTab,
  type NewEphemeralChatroomHandler,
  type TabType,
} from './chatroomSelectorModel';
import { ChatroomStatusIndicator } from './ChatroomStatusIndicator';
import { ListingEphemeralChildren } from './ListingEphemeralChildren';
import { useChatroomOpening } from './useChatroomOpening';
import { useMarkAsCurrent } from './useMarkAsCurrent';
import type { ChatroomWithStatus } from '../../context/ChatroomListingContext';
import { usePrivacyModeActive } from '../../context/PrivacyModeContext';
import { getChatroomDisplayName, isChatroomCompleted } from '../../viewModels/chatroomViewModel';
import { ChatroomBranchLine } from '../ChatroomBranchLine';
import { getMainChatroomBranch } from '../ephemeral/ephemeralRowState';
import { LifecycleConfirmDialog } from '../LifecycleConfirmDialog';

import { InlineFeedback } from '@/components/inline-feedback';
import { ChatroomLoader } from '@/components/ui/chatroom-loader';
import type { ChatroomStatus } from '@/domain/entities/chatroom-status';
import { cn } from '@/lib/utils';

/** Stops clicks inside a row cell from also selecting the row. */
function StopClickPropagation({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={className}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
      }}
    >
      {children}
    </div>
  );
}

interface ChatroomTableRowProps {
  chatroom: ChatroomWithStatus;
  status: ChatroomStatus | undefined;
  onSelect: (chatroomId: string) => void;
  onToggleFavorite: (e: React.MouseEvent, chatroomId: string) => void;
  onComplete: (e: React.MouseEvent, chatroomId: string) => void;
  onNewEphemeralChatroom: NewEphemeralChatroomHandler;
  /** Focus target outside the row for a successful mark-as-current. Only the Complete tab passes it. */
  focusListingFallback?: () => void;
  /** Stable ref object, so a table re-render never detaches the row node. */
  rowRef: RefObject<HTMLDivElement | null>;
}

// fallow-ignore-next-line complexity
function ChatroomTableRow({
  chatroom,
  status,
  onSelect,
  onToggleFavorite,
  onComplete,
  onNewEphemeralChatroom,
  focusListingFallback,
  rowRef,
}: ChatroomTableRowProps) {
  const completed = isChatroomCompleted(chatroom, status?.state);
  const privacyModeActive = usePrivacyModeActive();
  const branch = getMainChatroomBranch(chatroom, privacyModeActive);
  const { opening, handleSelect } = useChatroomOpening(onSelect, chatroom._id);
  const {
    pending: markAsCurrentPending,
    feedback: markAsCurrentFeedback,
    clearFeedback: clearMarkAsCurrentFeedback,
    markAsCurrent,
  } = useMarkAsCurrent(chatroom._id);

  return (
    <>
      <div
        ref={rowRef}
        role="button"
        tabIndex={0}
        aria-busy={opening}
        data-opening={opening}
        data-testid="chatroom-table-row"
        data-chatroom-id={chatroom._id}
        className={cn(
          'grid grid-cols-[32px_1fr_auto_40px] gap-4 px-4 py-3 border-b border-chatroom-border last:border-b-0 hover:bg-chatroom-bg-hover transition-all duration-100 text-left w-full cursor-pointer',
          opening && 'bg-chatroom-bg-hover cursor-progress'
        )}
        onClick={handleSelect}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handleSelect();
          }
        }}
      >
        {/* Favorite Star */}
        <StopClickPropagation className="flex items-center justify-center">
          <ChatroomFavoriteButton
            isFavorite={chatroom.isFavorite}
            onClick={(e) => onToggleFavorite(e, chatroom._id)}
          />
        </StopClickPropagation>
        {/* Name */}
        <div className="flex items-center min-w-0">
          {branch === null ? (
            <span className="text-xs font-bold uppercase tracking-wide text-chatroom-text-primary truncate">
              {getChatroomDisplayName(chatroom)}
            </span>
          ) : (
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-xs font-bold uppercase tracking-wide text-chatroom-text-primary truncate">
                {getChatroomDisplayName(chatroom)}
              </span>
              <ChatroomBranchLine branch={branch} testId="chatroom-table-row-branch" />
            </span>
          )}
        </div>
        {/* Status */}
        <div className="flex items-center min-w-0 sm:min-w-[120px]">
          {opening ? (
            <ChatroomLoader size="sm" />
          ) : (
            <ChatroomStatusIndicator activityStatus={status?.activityStatus} />
          )}
        </div>
        {/* Actions */}
        <StopClickPropagation className="flex items-center justify-center">
          <ChatroomActionsMenu
            chatroomId={chatroom._id}
            canComplete={!completed}
            canMarkAsCurrent={completed}
            markAsCurrentPending={markAsCurrentPending}
            allowNewEphemeral={!completed}
            triggerHoverClassName="hover:bg-chatroom-bg-tertiary"
            onComplete={(e) => onComplete(e, chatroom._id)}
            onMarkAsCurrent={markAsCurrent}
            onNewEphemeralChatroom={onNewEphemeralChatroom}
            focusListingFallback={focusListingFallback}
          />
        </StopClickPropagation>
      </div>
      <InlineFeedback
        feedback={markAsCurrentFeedback}
        onDismiss={clearMarkAsCurrentFeedback}
        data-testid="mark-as-current-error"
        className="mx-2 my-1"
      />
      <ListingEphemeralChildren
        surface="table"
        parentChatroomId={chatroom._id}
        parentDisplayName={getChatroomDisplayName(chatroom)}
        onOpen={onSelect}
        finalFocus={rowRef}
      />
    </>
  );
}

interface ChatroomTableProps {
  chatrooms: ChatroomWithStatus[];
  statuses: ReadonlyMap<string, ChatroomStatus>;
  onSelect: (chatroomId: string) => void;
  activeTab: TabType;
  onNewEphemeralChatroom: NewEphemeralChatroomHandler;
  /** Empty-state text for the tab and the search query. The caller owns the wording. */
  emptyMessage: string;
  /** Focus target outside the table for a successful mark-as-current. Only the Complete tab passes it. */
  focusListingFallback?: () => void;
  /** Focus target after a successful favorite toggle that removes the row. */
  focusAfterFavoriteToggle?: () => void;
}

function getRowFocusRef(
  refs: Map<string, RefObject<HTMLDivElement | null>>,
  chatroomId: string
): RefObject<HTMLDivElement | null> {
  let ref = refs.get(chatroomId);
  if (!ref) {
    ref = { current: null };
    refs.set(chatroomId, ref);
  }
  return ref;
}

/**
 * Table view for chatrooms - more compact, data-dense display
 */
export const ChatroomTable = memo(function ChatroomTable({
  chatrooms,
  statuses,
  onSelect,
  activeTab,
  onNewEphemeralChatroom,
  emptyMessage,
  focusListingFallback,
  focusAfterFavoriteToggle,
}: ChatroomTableProps) {
  const [completeDialogOpen, setCompleteDialogOpen] = useState(false);
  const [pendingCompleteChatroomId, setPendingCompleteChatroomId] = useState<string | null>(null);
  const toggleFavorite = useSessionMutation(api.chatrooms.toggleFavorite);
  const rowRefs = useRef(new Map<string, RefObject<HTMLDivElement | null>>());

  const handleToggleFavorite = useCallback(
    async (e: React.MouseEvent, chatroomId: string) => {
      e.stopPropagation();
      try {
        await toggleFavorite({
          chatroomId: chatroomId as Id<'chatroom_rooms'>,
        });
        // A favorited row leaves the table: favorites render only in the Favorites section.
        focusAfterFavoriteToggle?.();
      } catch (error) {
        console.error('Failed to toggle favorite:', error);
      }
    },
    [toggleFavorite, focusAfterFavoriteToggle]
  );

  const handleComplete = useCallback((e: React.MouseEvent, chatroomId: string) => {
    e.stopPropagation();
    setPendingCompleteChatroomId(chatroomId);
    setCompleteDialogOpen(true);
  }, []);

  // Filter chatrooms based on active tab
  const filteredChatrooms = useMemo(
    () =>
      chatrooms.filter((chatroom) =>
        isChatroomShownInTab(chatroom, statuses.get(chatroom._id)?.state, activeTab)
      ),
    [chatrooms, activeTab, statuses]
  );

  if (filteredChatrooms.length === 0) {
    return <div className="text-center py-12 text-chatroom-text-muted">{emptyMessage}</div>;
  }

  return (
    <>
      <div className="border-2 border-chatroom-border overflow-hidden">
        {/* Table Header */}
        <div className="grid grid-cols-[32px_1fr_auto_40px] gap-4 px-4 py-2 bg-chatroom-bg-tertiary border-b-2 border-chatroom-border">
          <span className="text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted" />
          <span className="text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted">
            Name
          </span>
          <span className="text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted">
            Status
          </span>
          <span className="text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted" />
        </div>
        {/* Table Rows */}
        {filteredChatrooms.map((chatroom) => {
          const rowFocusRef = getRowFocusRef(rowRefs.current, chatroom._id);
          return (
            <ChatroomTableRow
              key={chatroom._id}
              chatroom={chatroom}
              status={statuses.get(chatroom._id)}
              onSelect={onSelect}
              onToggleFavorite={handleToggleFavorite}
              onComplete={handleComplete}
              onNewEphemeralChatroom={onNewEphemeralChatroom}
              focusListingFallback={focusListingFallback}
              rowRef={rowFocusRef}
            />
          );
        })}
      </div>

      <LifecycleConfirmDialog
        open={completeDialogOpen}
        onOpenChange={(open) => {
          setCompleteDialogOpen(open);
          if (!open) setPendingCompleteChatroomId(null);
        }}
        chatroomId={(pendingCompleteChatroomId ?? chatrooms[0]?._id) as Id<'chatroom_rooms'>}
        action="complete"
      />
    </>
  );
});
