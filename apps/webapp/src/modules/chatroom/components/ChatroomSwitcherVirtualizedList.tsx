'use client';

import { CornerDownRight, Star } from 'lucide-react';
import { useCallback } from 'react';

import { ChatroomBranchLine } from './ChatroomBranchLine';
import {
  CHATROOM_SWITCHER_HEADING_ROW_HEIGHT,
  getChatroomSwitcherChildRowHeight,
  getChatroomSwitcherItemRowHeight,
  getChatroomSwitcherKeywords,
  getEphemeralChildSwitcherName,
  type ChatroomSwitcherRow,
} from './chatroomSwitcherRows';
import { VirtualizedScrollList } from './virtual-list';

import { CommandItem } from '@/components/ui/command';
import {
  getEphemeralChildRowModel,
  getMainChatroomBranch,
} from '@/modules/chatroom/components/ephemeral/ephemeralRowState';
import type { ChatroomWithStatus } from '@/modules/chatroom/context/ChatroomListingContext';
import { usePrivacyModeActive } from '@/modules/chatroom/context/PrivacyModeContext';
import { useChatroomStatus } from '@/modules/chatroom/hooks/useChatroomStatus';
import {
  getChatroomActivityIndicatorClasses,
  getChatroomActivityIndicatorLoadingClasses,
} from '@/modules/chatroom/utils/activityStatusDisplay';
import { getChatroomDisplayName } from '@/modules/chatroom/viewModels/chatroomViewModel';

const LIST_HEIGHT = 244;

interface ChatroomSwitcherVirtualizedListProps {
  rows: ChatroomSwitcherRow[];
  onSelect: (chatroomId: string) => void;
  scrollResetKey?: string;
  /** While a search is active, child rows render flush; the child icon and indentation imply a hierarchy the filtered list does not show. */
  isSearching: boolean;
}

export function ChatroomSwitcherVirtualizedList({
  rows,
  onSelect,
  scrollResetKey,
  isSearching,
}: ChatroomSwitcherVirtualizedListProps) {
  const estimateSize = useCallback((_index: number, row: ChatroomSwitcherRow) => {
    if (row.type === 'heading') return CHATROOM_SWITCHER_HEADING_ROW_HEIGHT;
    if (row.type === 'child') return getChatroomSwitcherChildRowHeight(row.child);
    return getChatroomSwitcherItemRowHeight(row.chatroom);
  }, []);

  const getItemKey = useCallback((_index: number, row: ChatroomSwitcherRow) => row.id, []);

  const renderItem = useCallback(
    (row: ChatroomSwitcherRow) => {
      if (row.type === 'heading') {
        return (
          <div
            className="px-4 py-1.5 text-xs font-bold uppercase tracking-wider text-chatroom-text-muted box-border overflow-hidden"
            style={{ height: CHATROOM_SWITCHER_HEADING_ROW_HEIGHT }}
          >
            {row.label}
          </div>
        );
      }
      if (row.type === 'child') {
        return (
          <ChatroomSwitcherChildItem row={row} onSelect={onSelect} isSearching={isSearching} />
        );
      }
      const chatroom = row.chatroom;
      return <ChatroomSwitcherItem chatroom={chatroom} onSelect={onSelect} />;
    },
    [onSelect, isSearching]
  );

  return (
    <VirtualizedScrollList
      items={rows}
      height={LIST_HEIGHT}
      estimateSize={estimateSize}
      getItemKey={getItemKey}
      renderItem={renderItem}
      scrollResetKey={scrollResetKey}
    />
  );
}

function ChatroomSwitcherItemName({
  chatroom,
  branch,
}: {
  chatroom: ChatroomWithStatus;
  branch: string | null;
}) {
  if (branch === null) {
    return (
      <span className="text-sm font-bold uppercase tracking-wide text-chatroom-text-primary flex-1 truncate">
        {getChatroomDisplayName(chatroom)}
      </span>
    );
  }
  return (
    <span className="flex min-w-0 flex-1 flex-col justify-center gap-0.5">
      <span className="min-w-0 truncate text-sm font-bold uppercase tracking-wide text-chatroom-text-primary">
        {getChatroomDisplayName(chatroom)}
      </span>
      <ChatroomBranchLine branch={branch} testId="chatroom-switcher-item-branch" />
    </span>
  );
}

function ChatroomSwitcherItem({
  chatroom,
  onSelect,
}: {
  chatroom: ChatroomWithStatus;
  onSelect: (chatroomId: string) => void;
}) {
  const { status } = useChatroomStatus(chatroom._id);
  const privacyModeActive = usePrivacyModeActive();
  const branch = getMainChatroomBranch(chatroom, privacyModeActive);
  return (
    <CommandItem
      key={chatroom._id}
      value={chatroom._id}
      keywords={getChatroomSwitcherKeywords(chatroom, privacyModeActive)}
      onSelect={() => onSelect(chatroom._id)}
      className="flex flex-row items-center gap-2 rounded-none cursor-pointer text-chatroom-text-primary hover:bg-chatroom-bg-hover data-[selected=true]:bg-chatroom-bg-hover data-[selected=true]:text-chatroom-text-primary box-border overflow-hidden"
      style={{ height: getChatroomSwitcherItemRowHeight(chatroom) }}
    >
      <span
        className={
          status
            ? getChatroomActivityIndicatorClasses(status.activityStatus)
            : getChatroomActivityIndicatorLoadingClasses()
        }
      />
      <ChatroomSwitcherItemName chatroom={chatroom} branch={branch} />
      {chatroom.isFavorite && (
        <Star
          size={10}
          className="text-chatroom-status-warning flex-shrink-0"
          fill="currentColor"
        />
      )}
      {chatroom.hasUnread && <span className="w-1.5 h-1.5 bg-chatroom-accent flex-shrink-0" />}
    </CommandItem>
  );
}

/** A child row sits under its parent and keeps the same phase dot and word as the listing. */
function ChatroomSwitcherChildItem({
  row,
  onSelect,
  isSearching,
}: {
  row: Extract<ChatroomSwitcherRow, { type: 'child' }>;
  onSelect: (chatroomId: string) => void;
  isSearching: boolean;
}) {
  const { child } = row;
  const { status } = useChatroomStatus(child.chatroomId);
  const privacyModeActive = usePrivacyModeActive();
  const model = getEphemeralChildRowModel(child, status?.activityStatus, privacyModeActive);
  const name = getEphemeralChildSwitcherName(child);
  const height = getChatroomSwitcherChildRowHeight(child);

  return (
    <CommandItem
      value={child.chatroomId}
      keywords={[name, row.parentName]}
      onSelect={() => onSelect(child.chatroomId)}
      className="flex flex-row items-center gap-2 rounded-none cursor-pointer text-chatroom-text-primary hover:bg-chatroom-bg-hover data-[selected=true]:bg-chatroom-bg-hover data-[selected=true]:text-chatroom-text-primary box-border overflow-hidden"
      style={{ height }}
    >
      <span className={model.indicatorClassName} />
      <ChatroomSwitcherChildPrefix isSearching={isSearching} />
      <span className="flex min-w-0 flex-1 flex-col justify-center gap-0.5">
        <span className="min-w-0 truncate text-xs font-bold uppercase leading-4 tracking-wide text-chatroom-text-primary">
          {name}
        </span>
        <ChatroomSwitcherChildBranch branch={model.branch} />
      </span>{' '}
      {model.word && (
        <span
          className={`flex-shrink-0 text-[9px] font-bold uppercase tracking-wide ${model.wordClassName}`}
        >
          {model.word}
        </span>
      )}
      {child.hasUnread && <span className="w-1.5 h-1.5 bg-chatroom-accent flex-shrink-0" />}
    </CommandItem>
  );
}

/** The child glyph and its indentation show only outside a search; a filtered list has no hierarchy to show. */
function ChatroomSwitcherChildPrefix({ isSearching }: { isSearching: boolean }) {
  if (isSearching) return null;
  return (
    <CornerDownRight
      size={12}
      aria-hidden
      className="ml-4 size-3 flex-shrink-0 text-chatroom-text-muted"
    />
  );
}

function ChatroomSwitcherChildBranch({ branch }: { branch: string | null }) {
  return <ChatroomBranchLine branch={branch} testId="chatroom-switcher-child-branch" />;
}
