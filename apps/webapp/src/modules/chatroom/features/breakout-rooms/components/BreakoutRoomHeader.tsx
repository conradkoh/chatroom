'use client';

// Nothing imports this package until UI-2 composes it (see the breakout rooms UI-1 brief).
// fallow-ignore-file unused-file

import { ArrowLeft, MoreHorizontal, RotateCw } from 'lucide-react';

import { formatRelativeTime } from '../../../workspace/components/shared';
import type { BreakoutRoomContext } from '../lib/breakoutCopy';
import { breakoutDotClass, breakoutStatusLabel } from '../lib/breakoutStatusDisplay';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

export interface BreakoutRoomHeaderProps {
  context: BreakoutRoomContext;
  /** `chatrooms.get().name`; the room context deliberately does not carry it. */
  roomName: string;
  /** Provisioning step or lifecycle-error copy for the line under the status. */
  statusDetail?: string | null;
  /** `retiredAt` from the retired summary; renders "retired 2d ago" when present. */
  retiredAt?: number | null;
  restartDisabledReason: string | null;
  restartError: string | null;
  onOpenParent: () => void;
  onRestart: () => void;
  onRetire: () => void;
}

/**
 * The breakout room header. Left is the parent link, centre the read-only room name and
 * status, right the restart action (stopped/failed only) and the room-actions menu
 * (never in a retired room). Restart and retire failures land inline, never in a toast.
 */
// fallow-ignore-next-line complexity
export function BreakoutRoomHeader({
  context,
  roomName,
  statusDetail,
  retiredAt,
  restartDisabledReason,
  restartError,
  onOpenParent,
  onRestart,
  onRetire,
}: BreakoutRoomHeaderProps) {
  const canRestart =
    !context.isReadOnly &&
    (context.displayStatus === 'stopped' || context.displayStatus === 'failed');
  const detailClass =
    context.displayStatus === 'failed'
      ? 'text-chatroom-status-error'
      : 'text-chatroom-text-secondary';

  return (
    <div data-testid="breakout-room-header" className="flex min-w-0 flex-1 items-center gap-2">
      <button
        type="button"
        data-testid="breakout-back-to-parent"
        aria-label={`Back to ${context.parentName}`}
        onClick={onOpenParent}
        className="flex min-w-0 shrink-0 items-center gap-1 text-xs text-chatroom-text-secondary hover:text-chatroom-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-chatroom-accent"
      >
        <ArrowLeft size={14} aria-hidden />
        <span className="hidden truncate md:inline">{context.parentName}</span>
      </button>

      <span aria-hidden className="text-chatroom-text-muted">
        /
      </span>

      <div className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-2">
          <span
            data-testid="breakout-room-name"
            className="truncate text-xs font-bold uppercase tracking-wide text-chatroom-text-primary"
          >
            {roomName}
          </span>
          <span aria-hidden className={breakoutDotClass(context.displayStatus)} />
          <span
            data-testid="breakout-room-status"
            className="shrink-0 text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted"
          >
            {breakoutStatusLabel(context.displayStatus)}
          </span>
          {context.isReadOnly && retiredAt != null ? (
            <span className="hidden shrink-0 text-[10px] text-chatroom-text-muted sm:inline">
              · retired {formatRelativeTime(retiredAt)}
            </span>
          ) : null}
        </span>

        {statusDetail ? (
          <span
            data-testid="breakout-room-status-detail"
            className={`truncate text-[10px] ${detailClass}`}
          >
            {statusDetail}
          </span>
        ) : null}

        {restartError ? (
          <span
            role="alert"
            data-testid="breakout-room-restart-error"
            className="truncate text-[10px] text-chatroom-status-error"
          >
            {restartError}
          </span>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {canRestart ? (
          <button
            type="button"
            data-testid="breakout-header-restart"
            onClick={onRestart}
            disabled={restartDisabledReason !== null}
            title={restartDisabledReason ?? 'Restart room'}
            className="inline-flex h-8 items-center gap-1 border border-chatroom-border px-2 text-[10px] font-bold uppercase tracking-wider text-chatroom-text-primary hover:bg-chatroom-bg-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RotateCw size={12} aria-hidden />
            Restart room
          </button>
        ) : null}

        {context.isReadOnly ? null : (
          <DropdownMenu>
            <DropdownMenuTrigger
              data-testid="breakout-header-actions"
              aria-label="Room actions"
              className="flex h-8 w-8 items-center justify-center text-chatroom-text-muted hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-chatroom-accent"
            >
              <MoreHorizontal size={14} aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                data-testid="breakout-header-retire"
                onSelect={onRetire}
                className="text-chatroom-status-error"
              >
                Retire room
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  );
}
