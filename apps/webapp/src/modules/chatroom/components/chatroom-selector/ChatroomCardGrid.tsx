'use client';

import { ChatroomCard } from './ChatroomCard';
import type { NewEphemeralChatroomHandler, TabType } from './chatroomSelectorModel';
import type { ChatroomWithStatus } from '../../context/ChatroomListingContext';

/**
 * The one card grid. The Active, recency and Favorites sections all render it,
 * so the columns and the ephemeral-child grouping cannot drift between them.
 *
 * 2 columns at 1024px give a 480px cell, 3 at 1280px give 400px, and 4 from
 * 1536px give 360px. Every desktop cell holds the 28px row triggers and the
 * stacked name and branch of the listing child row.
 */
export function ChatroomCardGrid({
  chatrooms,
  onSelect,
  activeTab,
  showInAnyTab = false,
  onNewEphemeralChatroom,
  focusListingFallback,
  focusAfterFavoriteToggle,
}: {
  chatrooms: ChatroomWithStatus[];
  onSelect: (chatroomId: string) => void;
  activeTab: TabType;
  /** Favorites sets this: the card skips the active-tab guard. */
  showInAnyTab?: boolean;
  onNewEphemeralChatroom: NewEphemeralChatroomHandler;
  /** Focus target outside the grid for a successful mark-as-current. Only the Complete tab passes it. */
  focusListingFallback?: () => void;
  /** Focus target after a successful favorite toggle that removes the card. */
  focusAfterFavoriteToggle?: () => void;
}) {
  return (
    // `items-start` keeps every cell top-aligned when a cell grows.
    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4 items-start">
      {chatrooms.map((chatroom) => (
        <ChatroomCard
          key={chatroom._id}
          chatroom={chatroom}
          onSelect={onSelect}
          activeTab={activeTab}
          showInAnyTab={showInAnyTab}
          onNewEphemeralChatroom={onNewEphemeralChatroom}
          focusListingFallback={focusListingFallback}
          focusAfterFavoriteToggle={focusAfterFavoriteToggle}
        />
      ))}
    </div>
  );
}
