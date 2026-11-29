'use client';

import { MoreHorizontal } from 'lucide-react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

/** The inline Restart button shared by a list row and the room header. */
export const BREAKOUT_ROOM_ACTION_CLASS =
  'inline-flex h-8 items-center gap-1 border border-chatroom-border px-2 text-[10px] font-bold uppercase tracking-wider text-chatroom-text-primary hover:bg-chatroom-bg-hover disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-chatroom-accent';

interface BreakoutRoomActionsMenuProps {
  /** Accessible name: the list row names its room (`Room actions for Breakout 2`), the header does not (`Room actions`). */
  ariaLabel: string;
  triggerTestId: string;
  retireTestId: string;
  onRetire: () => void;
}

/** The one "Retire room" menu used by a list row and the room header. */
export function BreakoutRoomActionsMenu({
  ariaLabel,
  triggerTestId,
  retireTestId,
  onRetire,
}: BreakoutRoomActionsMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-testid={triggerTestId}
        aria-label={ariaLabel}
        className="flex h-8 w-8 items-center justify-center text-chatroom-text-muted hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-chatroom-accent"
      >
        <MoreHorizontal size={14} aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          data-testid={retireTestId}
          onSelect={onRetire}
          className="text-chatroom-status-error"
        >
          Retire room
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
