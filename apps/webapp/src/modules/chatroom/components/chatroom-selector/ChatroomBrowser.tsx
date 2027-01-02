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
import {
  favoritesExplainEmptyTab,
  filterChatrooms,
  splitFavorites,
  type NewEphemeralChatroomHandler,
  type TabType,
  type ViewMode,
} from './chatroomSelectorModel';
import type { ChatroomWithStatus } from '../../context/ChatroomListingContext';
import { openContextManagedDialog } from '../../context/contextManagedDialogsController';
import { usePrivacyModeActive } from '../../context/PrivacyModeContext';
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
  // The chosen chatroom keeps the host mounted after the first open; `open` selects
  // the dialog, so closing never unmounts and never needs a fallback parent.
  const [newEphemeralParentId, setNewEphemeralParentId] = useState<Id<'chatroom_rooms'> | null>(
    null
  );
  const newEphemeralTriggerRef = useRef<HTMLButtonElement | null>(null);

  // A successful mark-as-current unmounts its card or row. Focus the search
  // input, which lives outside the list, instead of losing focus to the body.
  const focusSearchInput = useCallback(() => {
    searchInputRef.current?.focus();
  }, []);

  const handleClearSearch = useCallback(() => {
    setSearchQuery('');
    focusSearchInput();
  }, [focusSearchInput]);

  const handleNewEphemeralChatroom = useCallback<NewEphemeralChatroomHandler>(
    (chatroomId, trigger) => {
      newEphemeralTriggerRef.current = trigger;
      setNewEphemeralParentId(chatroomId);
      openContextManagedDialog('new-ephemeral-chatroom');
    },
    []
  );

  const handleNewEphemeralAfterClose = useCallback(() => {
    const trigger = newEphemeralTriggerRef.current;
    newEphemeralTriggerRef.current = null;
    setTimeout(() => {
      if (trigger?.isConnected) trigger.focus();
      else focusSearchInput();
    }, 0);
  }, [focusSearchInput]);

  // The search reads the same privacy state as the row labels, so a masked
  // branch never matches by its real text.
  const privacyModeActive = usePrivacyModeActive();
  // Filter by the search query, then group into priority sections.
  const filtered = useMemo(
    () => filterChatrooms(chatrooms, searchQuery, privacyModeActive),
    [chatrooms, searchQuery, privacyModeActive]
  );
  // A favourite renders only in the Favorites section. The tab lists, the table
  // view and the empty-tab messages read the non-favourite rows.
  const { favorites, nonFavorites } = useMemo(() => splitFavorites(filtered), [filtered]);
  const partitioned = useMemo(
    () => partitionChatroomListing(nonFavorites, statuses, activeEphemeralParentIds),
    [nonFavorites, statuses, activeEphemeralParentIds]
  );
  const orderedCurrent = useMemo(() => flattenPartitionedCurrent(partitioned), [partitioned]);
  const favoritesExplainEmptyList = useMemo(
    () => favoritesExplainEmptyTab(favorites, statuses, activeTab, searchQuery),
    [favorites, statuses, activeTab, searchQuery]
  );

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
        onSelect={onSelect}
        onNewEphemeralChatroom={handleNewEphemeralChatroom}
        focusAfterFavoriteToggle={focusSearchInput}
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
          favoritesExplainEmptyTab={favoritesExplainEmptyList}
          focusAfterFavoriteToggle={focusSearchInput}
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
          focusListingFallback={focusSearchInput}
          favoritesExplainEmptyTab={favoritesExplainEmptyList}
          focusAfterFavoriteToggle={focusSearchInput}
        />
      )}
      {newEphemeralParentId !== null && (
        <NewEphemeralChatroomDialog
          parentChatroomId={newEphemeralParentId}
          onAfterClose={handleNewEphemeralAfterClose}
        />
      )}
    </div>
  );
}
