'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { EphemeralEligibility } from '@workspace/backend/src/domain/usecase/chatroom/ephemeral-eligibility';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { CheckCircle, MoreVertical, Plus } from 'lucide-react';
import type React from 'react';
import { useRef } from 'react';

import type { NewEphemeralChatroomHandler } from './chatroomSelectorModel';
import { CHATROOM_MENU } from '../chatroomMenuCopy';
import { NEW_EPHEMERAL_CHATROOM_LABEL } from '../ephemeral/ephemeralCopy';
import { listingNewEphemeralEntryState } from '../ephemeral/newEphemeralEntry';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

export interface ChatroomActionsMenuProps {
  chatroomId: string;
  canArchive: boolean;
  /** False for a completed chatroom: no New Ephemeral Chatroom, and the eligibility read is skipped. */
  allowNewEphemeral: boolean;
  /** Per-surface trigger hover colour: the grid card and the table row use different tokens. */
  triggerHoverClassName: string;
  onArchive: (e: React.MouseEvent) => void;
  onNewEphemeralChatroom: NewEphemeralChatroomHandler;
}

// fallow-ignore-next-line complexity
export function ChatroomActionsMenu({
  chatroomId,
  canArchive,
  allowNewEphemeral,
  triggerHoverClassName,
  onArchive,
  onNewEphemeralChatroom,
}: ChatroomActionsMenuProps) {
  // The listing model types `_id` as string; the Convex query needs the branded id.
  const parentChatroomId = chatroomId as Id<'chatroom_rooms'>;
  const eligibility: EphemeralEligibility | undefined = useSessionQuery(
    api.chatrooms.getEphemeralEligibility,
    allowNewEphemeral ? { parentChatroomId } : 'skip'
  );
  const entry = listingNewEphemeralEntryState(eligibility);
  const triggerRef = useRef<HTMLButtonElement>(null);

  // Both hooks run before this return.
  if (!canArchive && !entry.menuItemVisible) return null;

  const handleNewEphemeral = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    onNewEphemeralChatroom(parentChatroomId, triggerRef.current);
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        ref={triggerRef}
        type="button"
        className={`w-7 h-7 flex items-center justify-center text-chatroom-text-muted hover:text-chatroom-text-primary ${triggerHoverClassName} transition-all duration-100`}
        onClick={(e) => e.stopPropagation()}
        aria-label="Chatroom actions"
      >
        <MoreVertical size={14} />
      </DropdownMenuTrigger>
      {/* A portaled click still bubbles through the React tree to a clickable card or row. */}
      <DropdownMenuContent
        align="end"
        className="min-w-[180px]"
        onClick={(e) => e.stopPropagation()}
      >
        {entry.menuItemVisible && (
          <DropdownMenuItem
            onClick={handleNewEphemeral}
            disabled={entry.disabled}
            data-testid="listing-new-ephemeral-chatroom"
            className="flex items-start gap-2 cursor-pointer"
          >
            <Plus size={14} className="mt-0.5 shrink-0" aria-hidden />
            <span className="flex min-w-0 flex-col">
              <span className="whitespace-nowrap">{NEW_EPHEMERAL_CHATROOM_LABEL}</span>
              {entry.reason && (
                <span
                  data-testid="listing-new-ephemeral-chatroom-reason"
                  className="max-w-[208px] whitespace-normal text-[10px] leading-3 text-chatroom-text-muted"
                >
                  {entry.reason}
                </span>
              )}
            </span>
          </DropdownMenuItem>
        )}
        {entry.menuItemVisible && canArchive && <DropdownMenuSeparator />}
        {canArchive && (
          <DropdownMenuItem onClick={onArchive}>
            <CheckCircle size={14} className="mr-2" />
            {CHATROOM_MENU.archive}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
