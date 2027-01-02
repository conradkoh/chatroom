'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionMutation } from 'convex-helpers/react/sessions';
import React, { memo, useCallback, useRef, useState } from 'react';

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
import { useChatroomStatus } from '../../hooks/useChatroomStatus';
import { getChatroomDisplayName, isChatroomCompleted } from '../../viewModels/chatroomViewModel';
import { createChatroomSelectKeyDown } from '../chatroom-select-keydown';
import { ChatroomBranchLine } from '../ChatroomBranchLine';
import { getMainChatroomBranch } from '../ephemeral/ephemeralRowState';
import { LifecycleConfirmDialog } from '../LifecycleConfirmDialog';

import { InlineFeedback } from '@/components/inline-feedback';
import { ChatroomLoader } from '@/components/ui/chatroom-loader';
import { cn } from '@/lib/utils';

export interface ChatroomCardProps {
  chatroom: ChatroomWithStatus;
  onSelect: (chatroomId: string) => void;
  activeTab: TabType;
  /** Favorites sets this: render the card on any tab. */
  showInAnyTab?: boolean;
  onNewEphemeralChatroom: NewEphemeralChatroomHandler;
  /** Focus target outside the card for a successful mark-as-current. Only the Complete tab passes it. */
  focusListingFallback?: () => void;
  /** Focus target after a successful favorite toggle that removes this card. */
  focusAfterFavoriteToggle?: () => void;
}

/** Live activity and state for one chatroom. Both are undefined until the status arrives. */
function useCardStatus(chatroomId: string) {
  const { status } = useChatroomStatus(chatroomId);
  return { activityStatus: status?.activityStatus, state: status?.state };
}

/** One chatroom in the grid. Renders nothing when the chatroom belongs to the other tab. */
// fallow-ignore-next-line complexity
export const ChatroomCard = memo(function ChatroomCard({
  chatroom,
  onSelect,
  activeTab,
  showInAnyTab,
  onNewEphemeralChatroom,
  focusListingFallback,
  focusAfterFavoriteToggle,
}: ChatroomCardProps) {
  const [completeDialogOpen, setCompleteDialogOpen] = useState(false);
  const { opening, handleSelect } = useChatroomOpening(onSelect, chatroom._id);
  const {
    pending: markAsCurrentPending,
    feedback: markAsCurrentFeedback,
    clearFeedback: clearMarkAsCurrentFeedback,
    markAsCurrent,
  } = useMarkAsCurrent(chatroom._id);
  const toggleFavorite = useSessionMutation(api.chatrooms.toggleFavorite);
  const { activityStatus, state } = useCardStatus(chatroom._id);
  const completed = isChatroomCompleted(chatroom, state);
  const privacyModeActive = usePrivacyModeActive();
  const branch = getMainChatroomBranch(chatroom, privacyModeActive);
  const selectRef = useRef<HTMLDivElement>(null);

  const handleToggleFavorite = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation(); // Prevent card click
      try {
        await toggleFavorite({
          chatroomId: chatroom._id as Id<'chatroom_rooms'>,
        });
        // A favorite moves between the Favorites section and its tab section on
        // every toggle, so this card always unmounts.
        focusAfterFavoriteToggle?.();
      } catch (error) {
        console.error('Failed to toggle favorite:', error);
      }
    },
    [toggleFavorite, chatroom._id, focusAfterFavoriteToggle]
  );

  const handleComplete = useCallback((e: React.MouseEvent) => {
    e.stopPropagation(); // Prevent card click
    setCompleteDialogOpen(true);
  }, []);

  // The Favorites section owns its membership, so its cards never hide by tab.
  if (!showInAnyTab && !isChatroomShownInTab(chatroom, state, activeTab)) {
    return null;
  }

  return (
    <div className="min-w-0" data-testid="chatroom-card-cell" data-chatroom-id={chatroom._id}>
      <div
        data-testid="chatroom-card-surface"
        className={cn(
          'bg-chatroom-bg-surface border-2 border-chatroom-border transition-all duration-100 hover:border-chatroom-border-strong',
          opening && 'border-chatroom-border-strong'
        )}
      >
        <div
          ref={selectRef}
          role="button"
          tabIndex={0}
          aria-busy={opening}
          data-opening={opening}
          className={cn(
            'w-full cursor-pointer p-2 text-left transition-colors duration-100 hover:bg-chatroom-bg-hover',
            opening && 'bg-chatroom-bg-hover cursor-progress'
          )}
          onClick={handleSelect}
          onKeyDown={createChatroomSelectKeyDown(handleSelect)}
          data-chat-status={activityStatus ?? 'loading'}
        >
          {/* Card Main */}
          <div className="flex justify-between items-center">
            <div className="flex items-center gap-2 flex-1 min-w-0 pr-2">
              {opening ? (
                <ChatroomLoader size="sm" />
              ) : (
                <ChatroomStatusIndicator activityStatus={activityStatus} />
              )}
              {branch === null ? (
                <span className="text-xs font-bold uppercase tracking-wide text-chatroom-text-secondary truncate">
                  {getChatroomDisplayName(chatroom)}
                </span>
              ) : (
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-xs font-bold uppercase tracking-wide text-chatroom-text-secondary truncate">
                    {getChatroomDisplayName(chatroom)}
                  </span>
                  <ChatroomBranchLine branch={branch} testId="chatroom-card-branch" />
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 flex-shrink-0">
              <ChatroomFavoriteButton
                isFavorite={chatroom.isFavorite}
                onClick={handleToggleFavorite}
              />
              <ChatroomActionsMenu
                chatroomId={chatroom._id}
                canComplete={!completed}
                canMarkAsCurrent={completed}
                markAsCurrentPending={markAsCurrentPending}
                allowNewEphemeral={!completed}
                triggerHoverClassName="hover:bg-chatroom-bg-hover"
                onComplete={handleComplete}
                onMarkAsCurrent={markAsCurrent}
                onNewEphemeralChatroom={onNewEphemeralChatroom}
                focusListingFallback={focusListingFallback}
              />
            </div>
          </div>
        </div>

        {/* One parent's active ephemeral children, at every width. The group
            returns null for a parent with no visible children. */}
        <ListingEphemeralChildren
          surface="card"
          parentChatroomId={chatroom._id}
          parentDisplayName={getChatroomDisplayName(chatroom)}
          onOpen={onSelect}
          finalFocus={selectRef}
        />
      </div>

      <InlineFeedback
        feedback={markAsCurrentFeedback}
        onDismiss={clearMarkAsCurrentFeedback}
        data-testid="mark-as-current-error"
        className="mt-2"
      />

      <LifecycleConfirmDialog
        open={completeDialogOpen}
        onOpenChange={setCompleteDialogOpen}
        chatroomId={chatroom._id as Id<'chatroom_rooms'>}
        action="complete"
      />
    </div>
  );
});
