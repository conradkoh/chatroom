'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useCallback, useMemo, useRef, useState } from 'react';

import { CompletedChatroomList, CurrentChatroomList } from './ChatroomListSections';
import {
  ChatroomSearchInput,
  ChatroomSelectorHeader,
  ChatroomTabBar,
  FavoritesSection,
} from './ChatroomSelectorChrome';
import { filterChatrooms, type TabType, type ViewMode } from './chatroomSelectorModel';
import type { ChatroomWithStatus } from '../../context/ChatroomListingContext';
import { openContextManagedDialog } from '../../context/contextManagedDialogsController';
import { InterruptedImportNotice } from '../../features/transfer/components/InterruptedImportNotice';
import {
  flattenPartitionedCurrent,
  partitionChatroomListing,
} from '../../utils/partitionChatroomListing';
import { NewEphemeralChatroomDialog } from '../ephemeral/NewEphemeralChatroomDialog';

import type { ChatroomStatus } from '@/domain/entities/chatroom-status';

interface ChatroomBrowserProps {
  chatrooms: ChatroomWithStatus[];
  statuses: ReadonlyMap<string, ChatroomStatus>;
  activeEphemeralParentIds: ReadonlySet<string>;
  onSelect: (chatroomId: string) => void;
  onCreate: () => void;
}

/**
 * The chatroom list once at least one chatroom exists: search, favourites, the Current and
 * Complete tabs, and grid or table views.
 */
export function ChatroomBrowser({
  chatrooms,
  statuses,
  activeEphemeralParentIds,
  onSelect,
  onCreate,
}: ChatroomBrowserProps) {
  const [activeTab, setActiveTab] = useState<TabType>('current');
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [searchQuery, setSearchQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [newEphemeralParentId, setNewEphemeralParentId] = useState<Id<'chatroom_rooms'> | null>(
    null
  );
  const [newEphemeralHostMounted, setNewEphemeralHostMounted] = useState(false);
  const newEphemeralTriggerRef = useRef<HTMLButtonElement | null>(null);

  const handleClearSearch = useCallback(() => {
    setSearchQuery('');
    searchInputRef.current?.focus();
  }, []);

  const handleNewEphemeralChatroom = useCallback(
    (chatroomId: string, trigger: HTMLButtonElement | null) => {
      newEphemeralTriggerRef.current = trigger;
      setNewEphemeralParentId(chatroomId as Id<'chatroom_rooms'>);
      setNewEphemeralHostMounted(true);
      openContextManagedDialog('new-ephemeral-chatroom');
    },
    []
  );

  const handleNewEphemeralAfterClose = useCallback(() => {
    const trigger = newEphemeralTriggerRef.current;
    newEphemeralTriggerRef.current = null;
    setNewEphemeralParentId(null);
    setTimeout(() => {
      if (trigger?.isConnected) trigger.focus();
      else searchInputRef.current?.focus();
    }, 0);
  }, []);

  // Filter by the search query, then group into priority sections.
  const filtered = useMemo(() => filterChatrooms(chatrooms, searchQuery), [chatrooms, searchQuery]);
  const partitioned = useMemo(
    () => partitionChatroomListing(filtered, statuses, activeEphemeralParentIds),
    [filtered, statuses, activeEphemeralParentIds]
  );
  const orderedCurrent = useMemo(() => flattenPartitionedCurrent(partitioned), [partitioned]);
  const favorites = useMemo(() => filtered.filter((c) => c.isFavorite), [filtered]);

  return (
    <div className="chatroom-root min-h-screen bg-chatroom-bg-primary text-chatroom-text-primary p-6">
      <InterruptedImportNotice className="mb-4" />
      <ChatroomSelectorHeader onCreate={onCreate} />
      <ChatroomSearchInput
        value={searchQuery}
        onChange={setSearchQuery}
        onClear={handleClearSearch}
        inputRef={searchInputRef}
      />
      <FavoritesSection
        favorites={favorites}
        activeTab={activeTab}
        searchQuery={searchQuery}
        onSelect={onSelect}
        onNewEphemeralChatroom={handleNewEphemeralChatroom}
      />
      <ChatroomTabBar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
      />
      {activeTab === 'current' ? (
        <CurrentChatroomList
          viewMode={viewMode}
          partitioned={partitioned}
          orderedCurrent={orderedCurrent}
          statuses={statuses}
          searchQuery={searchQuery}
          onSelect={onSelect}
          activeTab={activeTab}
          onNewEphemeralChatroom={handleNewEphemeralChatroom}
        />
      ) : (
        <CompletedChatroomList
          viewMode={viewMode}
          completed={partitioned.completed}
          statuses={statuses}
          searchQuery={searchQuery}
          onSelect={onSelect}
          activeTab={activeTab}
          onNewEphemeralChatroom={handleNewEphemeralChatroom}
        />
      )}
      {newEphemeralHostMounted && (
        <NewEphemeralChatroomDialog
          parentChatroomId={(newEphemeralParentId ?? chatrooms[0]._id) as Id<'chatroom_rooms'>}
          onAfterClose={handleNewEphemeralAfterClose}
        />
      )}
    </div>
  );
}
