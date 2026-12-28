'use client';

import { ChatroomCard } from './ChatroomCard';
import type { TabType } from './chatroomSelectorModel';
import type { ChatroomWithStatus } from '../../context/ChatroomListingContext';

import { useIsDesktop } from '@/hooks/useIsDesktop';

/**
 * The one card grid. The Active, recency and Favorites sections all render it,
 * so the columns and the ephemeral-child gate cannot drift between them.
 */
export function ChatroomCardGrid({
  chatrooms,
  onSelect,
  activeTab,
  onNewEphemeralChatroom,
}: {
  chatrooms: ChatroomWithStatus[];
  onSelect: (chatroomId: string) => void;
  activeTab: TabType;
  onNewEphemeralChatroom: (chatroomId: string, trigger: HTMLButtonElement | null) => void;
}) {
  // One media query for the whole grid, not one per card.
  const showEphemeralChildren = !useIsDesktop();

  return (
    // `items-start` keeps every cell top-aligned when a cell grows.
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 items-start">
      {chatrooms.map((chatroom) => (
        <ChatroomCard
          key={chatroom._id}
          chatroom={chatroom}
          onSelect={onSelect}
          activeTab={activeTab}
          showEphemeralChildren={showEphemeralChildren}
          onNewEphemeralChatroom={onNewEphemeralChatroom}
        />
      ))}
    </div>
  );
}
