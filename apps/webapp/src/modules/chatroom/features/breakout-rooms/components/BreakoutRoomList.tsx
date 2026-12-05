'use client';

import { useCallback, useState } from 'react';
import type { KeyboardEvent } from 'react';

import { BreakoutRoomListItem } from './BreakoutRoomListItem';
import { useNow } from '../../machines/lib/useNow';
import {
  restartDisabledReason,
  type BreakoutAvailability,
  type BreakoutRoomRow,
} from '../lib/breakoutCopy';

export interface BreakoutRoomListProps {
  rooms: readonly BreakoutRoomRow[];
  currentRoomId?: string;
  availability: BreakoutAvailability | undefined;
  onOpenRoom: (chatroomId: string) => void;
  onRestart: (chatroomId: string) => void;
  onRetire: (room: BreakoutRoomRow) => void;
}

/**
 * The parent's active rooms, already newest-first from the backend. One row button keeps
 * a roving tabindex; ArrowUp/ArrowDown move it and Home/End jump to the ends. Enter and
 * Space activate natively because the row is a `button`.
 *
 * Restart eligibility is per row: each room is only restartable on the parent's seed machine.
 */
// fallow-ignore-next-line complexity
export function BreakoutRoomList({
  rooms,
  currentRoomId,
  availability,
  onOpenRoom,
  onRestart,
  onRetire,
}: BreakoutRoomListProps) {
  const now = useNow(15_000);
  const [activeIndex, setActiveIndex] = useState(() =>
    Math.max(
      0,
      rooms.findIndex((room) => room.chatroomId === currentRoomId)
    )
  );

  // fallow-ignore-next-line complexity
  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLUListElement>) => {
    const rows = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-slot="breakout-room-row"]')
    );
    const index = rows.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;

    let next: number | null = null;
    if (event.key === 'ArrowDown') next = Math.min(index + 1, rows.length - 1);
    else if (event.key === 'ArrowUp') next = Math.max(index - 1, 0);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = rows.length - 1;
    if (next === null) return;

    event.preventDefault();
    rows[next]?.focus();
  }, []);

  if (rooms.length === 0) return null;

  const active = Math.min(activeIndex, rooms.length - 1);

  return (
    <ul
      data-testid="breakout-room-list"
      role="list"
      aria-label="Breakout rooms"
      className="border-t-2 border-chatroom-border"
      onKeyDown={handleKeyDown}
    >
      {rooms.map((room, index) => (
        <BreakoutRoomListItem
          key={room.chatroomId}
          room={room}
          isCurrent={room.chatroomId === currentRoomId}
          restartDisabledReason={restartDisabledReason(room, availability)}
          now={now}
          tabIndex={index === active ? 0 : -1}
          onFocus={() => setActiveIndex(index)}
          onOpen={() => onOpenRoom(room.chatroomId)}
          onRestart={() => onRestart(room.chatroomId)}
          onRetire={() => onRetire(room)}
        />
      ))}
    </ul>
  );
}
