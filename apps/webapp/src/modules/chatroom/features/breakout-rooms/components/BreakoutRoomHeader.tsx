'use client';

import { ArrowLeft, RotateCw } from 'lucide-react';

import { BREAKOUT_ROOM_ACTION_CLASS, BreakoutRoomActionsMenu } from './BreakoutRoomActionsMenu';
import { formatRelativeTime } from '../../../workspace/components/shared';
import type { BreakoutRoomContext } from '../lib/breakoutCopy';
import { breakoutDotClass, breakoutStatusLabel } from '../lib/breakoutStatusDisplay';

export interface BreakoutRoomHeaderProps {
  context: BreakoutRoomContext;
  /** `chatrooms.get().name`; the room context deliberately does not carry it. */
  roomName: string;
  /** Provisioning step or lifecycle-error copy for the line under the status. */
  statusDetail?: string | null;
  stalled: boolean;
  /** `retiredAt` from the retired summary; renders "retired 2d ago" when present. */
  retiredAt?: number | null;
  restartDisabledReason: string | null;
  restartError: string | null;
  onOpenParent: () => void;
  onRestart: () => void;
  onRetire: () => void;
}

/**
 * The breakout room header. Left is the parent link, centre the read-only room name with
 * status under the name, right the restart action (stopped/failed only) and the room-actions menu
 * (never in a retired room). Restart is icon-only below `sm`. Restart and retire failures land
 * inline, never in a toast.
 */
// fallow-ignore-next-line complexity
export function BreakoutRoomHeader({
  context,
  roomName,
  statusDetail,
  stalled,
  retiredAt,
  restartDisabledReason,
  restartError,
  onOpenParent,
  onRestart,
  onRetire,
}: BreakoutRoomHeaderProps) {
  const canRestart =
    !context.isReadOnly &&
    (context.displayStatus === 'stopped' ||
      context.displayStatus === 'failed' ||
      (context.displayStatus === 'starting' && stalled));
  const detailClass =
    context.displayStatus === 'failed'
      ? 'text-chatroom-status-error'
      : stalled
        ? 'text-chatroom-status-warning'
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
        <span
          data-testid="breakout-room-name"
          className="truncate text-xs font-bold uppercase tracking-wide text-chatroom-text-primary"
        >
          {roomName}
        </span>
        <span className="flex min-w-0 items-center gap-2">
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
            className={`break-words text-[10px] ${detailClass}`}
          >
            {statusDetail}
          </span>
        ) : null}

        {canRestart && restartError ? (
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
            aria-label="Restart room"
            onClick={onRestart}
            disabled={restartDisabledReason !== null}
            title={restartDisabledReason ?? 'Restart room'}
            className={`${BREAKOUT_ROOM_ACTION_CLASS} max-sm:w-8 max-sm:justify-center max-sm:px-0`}
          >
            <RotateCw size={12} aria-hidden />
            <span className="hidden sm:inline">Restart room</span>
          </button>
        ) : null}

        {context.isReadOnly ? null : (
          <BreakoutRoomActionsMenu
            ariaLabel="Room actions"
            triggerTestId="breakout-header-actions"
            retireTestId="breakout-header-retire"
            onRetire={onRetire}
          />
        )}
      </div>
    </div>
  );
}
