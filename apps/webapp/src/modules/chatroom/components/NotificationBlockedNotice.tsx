'use client';

import { AlertTriangle } from 'lucide-react';

import {
  useNotificationBlockedReason,
  type NotificationBlockedState,
} from '../hooks/useNotificationBlockedReason';
import {
  NOTIFICATION_BLOCKED_COPY,
  REQUEST_NOT_GRANTED_MESSAGE,
  type NotificationBlockedCopy,
  type NotificationBlockedReason,
} from '../utils/notificationBlockedReason';

import { Button } from '@/components/ui/button';

function isOutcomeShown(
  reason: NotificationBlockedReason,
  outcome: NotificationBlockedState['outcome']
): boolean {
  return reason === 'permission-default' && outcome === 'default';
}

function buildAnnouncement(
  reason: NotificationBlockedReason | null,
  outcome: NotificationBlockedState['outcome']
): string {
  if (reason === null) return '';
  const copy = NOTIFICATION_BLOCKED_COPY[reason];
  const outcomeText = isOutcomeShown(reason, outcome) ? ` ${REQUEST_NOT_GRANTED_MESSAGE}` : '';
  return `${copy.label}. ${copy.message}${outcomeText}`;
}

/** Keeps the pending flags off the button until a request starts. */
function pendingFlag(isRequesting: boolean): true | undefined {
  return isRequesting ? true : undefined;
}

function actionLabelFor(copy: NotificationBlockedCopy): string | null {
  return copy.action === 'request-permission' ? copy.actionLabel : null;
}

function NoticeBand({
  reason,
  copy,
  isRequesting,
  outcome,
  requestPermission,
}: {
  reason: NotificationBlockedReason;
  copy: NotificationBlockedCopy;
  isRequesting: boolean;
  outcome: NotificationBlockedState['outcome'];
  requestPermission: () => void;
}) {
  const actionLabel = actionLabelFor(copy);
  const pending = pendingFlag(isRequesting);

  return (
    <div
      data-testid="notification-blocked-notice"
      data-state={reason}
      className="flex shrink-0 items-start gap-2 border-b-2 border-chatroom-status-warning/40 bg-chatroom-status-warning/10 px-3 py-2 font-sans text-chatroom-text-primary md:items-center md:gap-3 md:px-6 md:py-2.5"
    >
      <AlertTriangle
        size={14}
        aria-hidden
        className="mt-0.5 shrink-0 text-chatroom-status-warning md:mt-0"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 md:flex-row md:items-center md:gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-[10px] leading-4 font-bold uppercase tracking-wider text-chatroom-status-warning">
            {copy.label}
          </p>
          <p className="text-xs leading-4 text-chatroom-text-secondary">{copy.message}</p>
          {isOutcomeShown(reason, outcome) && (
            <p
              data-testid="notification-blocked-outcome"
              className="mt-1 text-[10px] leading-4 font-bold uppercase tracking-wider text-chatroom-status-warning"
            >
              {REQUEST_NOT_GRANTED_MESSAGE}
            </p>
          )}
        </div>
        {actionLabel !== null && (
          <Button
            type="button"
            variant="default"
            size="sm"
            data-testid="notification-blocked-action"
            aria-busy={pending}
            aria-disabled={pending}
            onClick={requestPermission}
            className="h-9 w-full shrink-0 px-3 text-[10px] leading-4 font-bold uppercase tracking-wider aria-disabled:pointer-events-none aria-disabled:opacity-50 md:h-8 md:w-auto"
          >
            {actionLabel}
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * Persistent notice for blocked browser notifications.
 *
 * Mounted once in the authenticated app shell. It has no dismiss control: the
 * band stays until the blocked state clears (permission granted, or a service
 * worker controller arrives).
 */
export function NotificationBlockedNotice() {
  const { reason, isRequesting, outcome, requestPermission } = useNotificationBlockedReason();

  return (
    <>
      <p role="status" data-testid="notification-blocked-announcement" className="sr-only">
        {buildAnnouncement(reason, outcome)}
      </p>
      {reason !== null && (
        <NoticeBand
          reason={reason}
          copy={NOTIFICATION_BLOCKED_COPY[reason]}
          isRequesting={isRequesting}
          outcome={outcome}
          requestPermission={requestPermission}
        />
      )}
    </>
  );
}
