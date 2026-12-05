'use client';

import { isBreakoutProvisioningStalled } from '@workspace/backend/src/domain/entities/breakout-room';
import { ChevronRight, RotateCw } from 'lucide-react';

import { BREAKOUT_ROOM_ACTION_CLASS, BreakoutRoomActionsMenu } from './BreakoutRoomActionsMenu';
import type { BreakoutRoomRow } from '../lib/breakoutCopy';
import { BREAKOUT_ROW_BOX_CLASS, BREAKOUT_ROW_DIVIDER_CLASS } from '../lib/breakoutRowClasses';
import { breakoutDotClass, breakoutStatusLabel } from '../lib/breakoutStatusDisplay';

export interface BreakoutRoomListItemProps {
  room: BreakoutRoomRow;
  isCurrent: boolean;
  restartDisabledReason: string | null;
  now: number;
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
  now,
  tabIndex,
  onFocus,
  onOpen,
  onRestart,
  onRetire,
}: BreakoutRoomListItemProps) {
  const canRestart =
    room.lifecycle === 'stopped' ||
    room.lifecycle === 'failed' ||
    (room.lifecycle === 'provisioning' && isBreakoutProvisioningStalled(room, now));

  return (
    <li className={BREAKOUT_ROW_DIVIDER_CLASS}>
      <div
        className={
          isCurrent ? 'group flex items-stretch bg-chatroom-bg-hover' : 'group flex items-stretch'
        }
      >
        <button
          type="button"
          data-slot="breakout-room-row"
          data-testid="breakout-room-row"
          data-chatroom-id={room.chatroomId}
          onClick={onOpen}
          onFocus={onFocus}
          tabIndex={tabIndex}
          aria-current={isCurrent ? 'true' : undefined}
          className={`${BREAKOUT_ROW_BOX_CLASS} text-left transition-colors duration-100 hover:bg-chatroom-bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-chatroom-accent`}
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
              className={BREAKOUT_ROOM_ACTION_CLASS}
            >
              <RotateCw size={12} aria-hidden />
              Restart room
            </button>
          ) : null}
          <BreakoutRoomActionsMenu
            ariaLabel={`Room actions for ${room.name}`}
            triggerTestId="breakout-room-actions"
            retireTestId="breakout-room-retire"
            onRetire={onRetire}
          />
        </div>
      </div>
    </li>
  );
}
