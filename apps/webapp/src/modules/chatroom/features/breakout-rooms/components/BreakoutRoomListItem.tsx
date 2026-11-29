'use client';

// Nothing imports this package until UI-2 composes it (see the breakout rooms UI-1 brief).
// fallow-ignore-file unused-file unused-export

import { ChevronRight, MoreHorizontal, RotateCw } from 'lucide-react';

import type { BreakoutRoomRow } from '../lib/breakoutCopy';
import { breakoutDotClass, breakoutStatusLabel } from '../lib/breakoutStatusDisplay';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

const ROW_ACTION_CLASS =
  'inline-flex h-8 items-center gap-1 border border-chatroom-border px-2 text-[10px] font-bold uppercase tracking-wider text-chatroom-text-primary hover:bg-chatroom-bg-hover disabled:cursor-not-allowed disabled:opacity-50';

export interface BreakoutRoomListItemProps {
  room: BreakoutRoomRow;
  isCurrent: boolean;
  restartDisabledReason: string | null;
  /** Roving tabindex owned by `BreakoutRoomList`; the list always passes 0 or -1. */
  tabIndex?: number;
  onFocus?: () => void;
  onOpen: () => void;
  onRestart: () => void;
  onRetire: () => void;
}

/** One room in the parent's active list. */
// fallow-ignore-next-line complexity
export function BreakoutRoomListItem({
  room,
  isCurrent,
  restartDisabledReason,
  tabIndex,
  onFocus,
  onOpen,
  onRestart,
  onRetire,
}: BreakoutRoomListItemProps) {
  const canRestart = room.lifecycle === 'stopped' || room.lifecycle === 'failed';

  return (
    <li className="border-b border-chatroom-border">
      <div
        className={
          isCurrent ? 'group flex items-stretch bg-chatroom-bg-hover' : 'group flex items-stretch'
        }
      >
        <button
          type="button"
          data-testid="breakout-room-row"
          data-chatroom-id={room.chatroomId}
          onClick={onOpen}
          onFocus={onFocus}
          tabIndex={tabIndex}
          aria-current={isCurrent ? 'true' : undefined}
          className="flex min-h-12 min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left transition-colors duration-100 hover:bg-chatroom-bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-chatroom-accent"
        >
          <span aria-hidden className={breakoutDotClass(room.displayStatus)} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-bold uppercase tracking-wide text-chatroom-text-primary">
              {room.name}
            </span>
            <span className="block truncate text-[10px] text-chatroom-text-secondary">
              {room.teamName} · {room.machineName}
            </span>
          </span>
          <span
            data-testid="breakout-room-status"
            className="shrink-0 text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted"
          >
            {breakoutStatusLabel(room.displayStatus)}
          </span>
          {room.needsUser ? (
            <span
              data-testid="breakout-room-needs-you"
              className="shrink-0 bg-chatroom-status-warning px-1 text-[9px] font-bold uppercase tracking-wider text-chatroom-bg-primary"
            >
              Needs you
            </span>
          ) : null}
          <ChevronRight
            size={14}
            aria-hidden
            className="shrink-0 text-chatroom-text-muted group-hover:text-chatroom-text-primary"
          />
        </button>

        <div className="flex shrink-0 items-center gap-1 pr-2">
          {canRestart ? (
            <button
              type="button"
              data-testid="breakout-room-restart"
              onClick={onRestart}
              disabled={restartDisabledReason !== null}
              title={restartDisabledReason ?? 'Restart room'}
              className={ROW_ACTION_CLASS}
            >
              <RotateCw size={12} aria-hidden />
              Restart room
            </button>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger
              data-testid="breakout-room-actions"
              aria-label={`Room actions for ${room.name}`}
              className="flex h-8 w-8 items-center justify-center text-chatroom-text-muted hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-chatroom-accent"
            >
              <MoreHorizontal size={14} aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                data-testid="breakout-room-retire"
                onSelect={onRetire}
                className="text-chatroom-status-error"
              >
                Retire room
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </li>
  );
}
