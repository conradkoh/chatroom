'use client';

import { ChatroomCardGrid } from './ChatroomCardGrid';
import type { NewEphemeralChatroomHandler, TabType, ViewMode } from './chatroomSelectorModel';
import { ChatroomTable } from './ChatroomTable';
import type { ChatroomWithStatus } from '../../context/ChatroomListingContext';
import { RECENCY_SECTIONS } from '../../utils/partitionChatroomListing';

import type { ChatroomStatus } from '@/domain/entities/chatroom-status';

interface PartitionedChatrooms {
  active: ChatroomWithStatus[];
  recentByRecency: Record<string, ChatroomWithStatus[]>;
  completed: ChatroomWithStatus[];
}

interface ChatroomListProps {
  viewMode: ViewMode;
  statuses: ReadonlyMap<string, ChatroomStatus>;
  searchQuery: string;
  onSelect: (chatroomId: string) => void;
  activeTab: TabType;
  onNewEphemeralChatroom: NewEphemeralChatroomHandler;
  /** True when the Favorites section holds the rooms this tab list is missing. */
  favoritesExplainEmptyTab: boolean;
  /** Focus target after a successful favorite toggle that removes the card or row. */
  focusAfterFavoriteToggle: () => void;
}

function EmptyListMessage({ message }: { message: string }) {
  return <div className="text-center py-12 text-chatroom-text-muted">{message}</div>;
}

function currentEmptyMessage(searchQuery: string, favoritesExplain: boolean): string {
  if (searchQuery.trim() !== '') {
    return favoritesExplain
      ? 'All matching chatrooms are in Favorites'
      : 'No chatrooms match your search';
  }
  return favoritesExplain ? 'All current chatrooms are in Favorites' : 'No current chatrooms';
}

function completedEmptyMessage(searchQuery: string, favoritesExplain: boolean): string {
  if (searchQuery.trim() !== '') {
    return favoritesExplain
      ? 'All matching chatrooms are in Favorites'
      : 'No completed chatrooms match your search';
  }
  return favoritesExplain ? 'All completed chatrooms are in Favorites' : 'No completed chatrooms';
}

/** Current tab: an Active section, then recency buckets. Falls back to the table view when selected. */
export function CurrentChatroomList({
  viewMode,
  partitioned,
  orderedCurrent,
  statuses,
  searchQuery,
  onSelect,
  activeTab,
  onNewEphemeralChatroom,
  favoritesExplainEmptyTab,
  focusAfterFavoriteToggle,
}: ChatroomListProps & {
  partitioned: PartitionedChatrooms;
  orderedCurrent: ChatroomWithStatus[];
}) {
  const emptyMessage = currentEmptyMessage(searchQuery, favoritesExplainEmptyTab);
  if (viewMode === 'table') {
    return (
      <ChatroomTable
        chatrooms={orderedCurrent}
        statuses={statuses}
        onSelect={onSelect}
        activeTab={activeTab}
        onNewEphemeralChatroom={onNewEphemeralChatroom}
        emptyMessage={emptyMessage}
        focusAfterFavoriteToggle={focusAfterFavoriteToggle}
      />
    );
  }
  if (orderedCurrent.length === 0) {
    return <EmptyListMessage message={emptyMessage} />;
  }
  return (
    <div className="space-y-6">
      {partitioned.active.length > 0 && (
        <div>
          <div className="flex items-center gap-1.5 mb-3">
            <span className="w-1.5 h-1.5 bg-chatroom-status-success flex-shrink-0" />
            <h2 className="text-xs font-bold uppercase tracking-widest text-chatroom-text-muted">
              Active
            </h2>
          </div>
          <ChatroomCardGrid
            chatrooms={partitioned.active}
            onSelect={onSelect}
            activeTab={activeTab}
            onNewEphemeralChatroom={onNewEphemeralChatroom}
            focusAfterFavoriteToggle={focusAfterFavoriteToggle}
          />
        </div>
      )}

      {RECENCY_SECTIONS.map(({ key, label }) => {
        const items = partitioned.recentByRecency[key];
        if (items.length === 0) return null;
        return (
          <div key={key}>
            <h2 className="text-xs font-bold uppercase tracking-widest text-chatroom-text-muted mb-3">
              {label}
            </h2>
            <ChatroomCardGrid
              chatrooms={items}
              onSelect={onSelect}
              activeTab={activeTab}
              onNewEphemeralChatroom={onNewEphemeralChatroom}
              focusAfterFavoriteToggle={focusAfterFavoriteToggle}
            />
          </div>
        );
      })}
    </div>
  );
}

/** Complete tab: a flat grid, or the table view when selected. */
export function CompletedChatroomList({
  viewMode,
  completed,
  statuses,
  searchQuery,
  onSelect,
  activeTab,
  onNewEphemeralChatroom,
  focusListingFallback,
  favoritesExplainEmptyTab,
  focusAfterFavoriteToggle,
}: ChatroomListProps & {
  completed: ChatroomWithStatus[];
  /** Focus target outside the list for a successful mark-as-current. */
  focusListingFallback?: () => void;
}) {
  const emptyMessage = completedEmptyMessage(searchQuery, favoritesExplainEmptyTab);
  if (viewMode === 'table') {
    return (
      <ChatroomTable
        chatrooms={completed}
        statuses={statuses}
        onSelect={onSelect}
        activeTab={activeTab}
        onNewEphemeralChatroom={onNewEphemeralChatroom}
        emptyMessage={emptyMessage}
        focusListingFallback={focusListingFallback}
        focusAfterFavoriteToggle={focusAfterFavoriteToggle}
      />
    );
  }
  if (completed.length === 0) {
    return <EmptyListMessage message={emptyMessage} />;
  }
  return (
    <ChatroomCardGrid
      chatrooms={completed}
      onSelect={onSelect}
      activeTab={activeTab}
      onNewEphemeralChatroom={onNewEphemeralChatroom}
      focusListingFallback={focusListingFallback}
      focusAfterFavoriteToggle={focusAfterFavoriteToggle}
    />
  );
}
