'use client';

import { CornerDownRight, Star } from 'lucide-react';
import { useCallback } from 'react';

import {
  CHATROOM_SWITCHER_HEADING_ROW_HEIGHT,
  CHATROOM_SWITCHER_ITEM_ROW_HEIGHT,
  getChatroomSwitcherKeywords,
  getEphemeralChildSwitcherName,
  type ChatroomSwitcherRow,
} from './chatroomSwitcherRows';
import { VirtualizedScrollList } from './virtual-list';

import { CommandItem } from '@/components/ui/command';
import { getEphemeralChildRowModel } from '@/modules/chatroom/components/ephemeral/ephemeralRowState';
import { chatroomLabelClassName } from '@/modules/chatroom/components/shared/industrialDialogStyles';
import type { ChatroomWithStatus } from '@/modules/chatroom/context/ChatroomListingContext';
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
}

export function ChatroomSwitcherVirtualizedList({
  rows,
  onSelect,
  scrollResetKey,
}: ChatroomSwitcherVirtualizedListProps) {
  const estimateSize = useCallback((_index: number, row: ChatroomSwitcherRow) => {
    if (row.type === 'heading') return CHATROOM_SWITCHER_HEADING_ROW_HEIGHT;
    return CHATROOM_SWITCHER_ITEM_ROW_HEIGHT;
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
        return <ChatroomSwitcherChildItem row={row} onSelect={onSelect} />;
      }
      const chatroom = row.chatroom;
      return <ChatroomSwitcherItem chatroom={chatroom} onSelect={onSelect} />;
    },
    [onSelect]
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

function ChatroomSwitcherItem({
  chatroom,
  onSelect,
}: {
  chatroom: ChatroomWithStatus;
  onSelect: (chatroomId: string) => void;
}) {
  const { status } = useChatroomStatus(chatroom._id);
  return (
    <CommandItem
      key={chatroom._id}
      value={chatroom._id}
      keywords={getChatroomSwitcherKeywords(chatroom)}
      onSelect={() => onSelect(chatroom._id)}
      className="flex flex-row items-center gap-2 rounded-none cursor-pointer text-chatroom-text-primary hover:bg-chatroom-bg-hover data-[selected=true]:bg-chatroom-bg-hover data-[selected=true]:text-chatroom-text-primary box-border overflow-hidden"
      style={{ height: CHATROOM_SWITCHER_ITEM_ROW_HEIGHT }}
    >
      <span
        className={
          status
            ? getChatroomActivityIndicatorClasses(status.activityStatus)
            : getChatroomActivityIndicatorLoadingClasses()
        }
      />
      <span className="text-sm font-bold uppercase tracking-wide text-chatroom-text-primary flex-1 truncate">
        {getChatroomDisplayName(chatroom)}
      </span>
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
}: {
  row: Extract<ChatroomSwitcherRow, { type: 'child' }>;
  onSelect: (chatroomId: string) => void;
}) {
  const { child } = row;
  const { status } = useChatroomStatus(child.chatroomId);
  const model = getEphemeralChildRowModel(child, status?.activityStatus);
  const name = getEphemeralChildSwitcherName(child);

  return (
    <CommandItem
      value={child.chatroomId}
      keywords={[name, row.parentName]}
      onSelect={() => onSelect(child.chatroomId)}
      className="flex flex-row items-center gap-2 rounded-none cursor-pointer text-chatroom-text-primary hover:bg-chatroom-bg-hover data-[selected=true]:bg-chatroom-bg-hover data-[selected=true]:text-chatroom-text-primary box-border overflow-hidden"
      style={{ height: CHATROOM_SWITCHER_ITEM_ROW_HEIGHT }}
    >
      <span className={model.indicatorClassName} />
      <CornerDownRight
        size={12}
        aria-hidden
        className="ml-4 size-3 flex-shrink-0 text-chatroom-text-muted"
      />
      <span className="flex-1 truncate text-xs font-bold uppercase tracking-wide text-chatroom-text-primary">
        {name}
      </span>
      {model.word && (
        <span className={`flex-shrink-0 ${chatroomLabelClassName} ${model.wordClassName}`}>
          {model.word}
        </span>
      )}
      {child.hasUnread && <span className="w-1.5 h-1.5 bg-chatroom-accent flex-shrink-0" />}
    </CommandItem>
  );
}
