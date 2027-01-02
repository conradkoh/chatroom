'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { EphemeralEligibility } from '@workspace/backend/src/domain/usecase/chatroom/ephemeral-eligibility';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { CheckCircle, MoreVertical, Plus, RotateCcw } from 'lucide-react';
import type React from 'react';
import { useRef, useState } from 'react';

import type { NewEphemeralChatroomHandler } from './chatroomSelectorModel';
import type { MarkAsCurrentOutcome } from './useMarkAsCurrent';
import { CHATROOM_MENU, CHATROOM_MENU_COMPLETE_ICON_CLASS_NAME } from '../chatroomMenuCopy';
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
  canComplete: boolean;
  /** True for a completed main chatroom: the menu shows Mark as Current and nothing else. */
  canMarkAsCurrent: boolean;
  /** True while the mark-as-current write runs: the item stays disabled and the menu stays open. */
  markAsCurrentPending: boolean;
  /** False for a completed chatroom: no New Ephemeral Chatroom, and the eligibility read is skipped. */
  allowNewEphemeral: boolean;
  /** Per-surface trigger hover colour: the grid card and the table row use different tokens. */
  triggerHoverClassName: string;
  onComplete: (e: React.MouseEvent) => void;
  onMarkAsCurrent: () => Promise<MarkAsCurrentOutcome>;
  onNewEphemeralChatroom: NewEphemeralChatroomHandler;
  /**
   * Focus target outside the card or row for a successful mark-as-current.
   * Success unmounts the card or row, so focus cannot stay on the trigger.
   */
  focusListingFallback?: () => void;
}

// fallow-ignore-next-line complexity
export function ChatroomActionsMenu({
  chatroomId,
  canComplete,
  canMarkAsCurrent,
  markAsCurrentPending,
  allowNewEphemeral,
  triggerHoverClassName,
  onComplete,
  onMarkAsCurrent,
  onNewEphemeralChatroom,
  focusListingFallback,
}: ChatroomActionsMenuProps) {
  // The listing model types `_id` as string; the Convex query needs the branded id.
  const parentChatroomId = chatroomId as Id<'chatroom_rooms'>;
  const eligibility: EphemeralEligibility | undefined = useSessionQuery(
    api.chatrooms.getEphemeralEligibility,
    allowNewEphemeral ? { parentChatroomId } : 'skip'
  );
  const entry = listingNewEphemeralEntryState(eligibility);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  // All hooks run before this return.
  if (!canComplete && !canMarkAsCurrent && !entry.menuItemVisible) return null;

  const handleNewEphemeral = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    onNewEphemeralChatroom(parentChatroomId, triggerRef.current);
  };

  const handleMarkAsCurrent = async (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (markAsCurrentPending) {
      e.preventDefault();
      return;
    }
    const outcome = await onMarkAsCurrent();
    // A write is already running: keep the open, disabled pending item as it is.
    if (outcome === 'already-in-progress') return;
    setMenuOpen(false);
    if (outcome === 'restored') {
      setTimeout(() => {
        const active = document.activeElement;
        if (active === document.body || active === triggerRef.current) {
          focusListingFallback?.();
        }
      }, 0);
    }
  };

  return (
    <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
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
        {entry.menuItemVisible && canComplete && <DropdownMenuSeparator />}
        {canComplete && (
          <DropdownMenuItem onClick={onComplete}>
            <CheckCircle size={14} className={`mr-2 ${CHATROOM_MENU_COMPLETE_ICON_CLASS_NAME}`} />
            {CHATROOM_MENU.complete}
          </DropdownMenuItem>
        )}
        {canMarkAsCurrent && (
          <DropdownMenuItem
            closeOnClick={false}
            disabled={markAsCurrentPending}
            data-testid="listing-mark-as-current"
            className={markAsCurrentPending ? 'cursor-pointer opacity-50' : 'cursor-pointer'}
            onClick={handleMarkAsCurrent}
          >
            <RotateCcw size={14} className="mr-2" aria-hidden />
            {CHATROOM_MENU.markAsCurrent}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
