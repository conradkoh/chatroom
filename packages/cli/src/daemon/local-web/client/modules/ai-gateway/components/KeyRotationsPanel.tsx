import {
  formatGatewayDateTime,
  formatGatewayTime,
  formatKeyRotationFailureKind,
  formatKeyRotationOutcome,
  formatSessionLabel,
} from '../format';
import type { KeyRotationOutcome, KeyRotationView } from '../schemas';

import { cn } from '@/lib/utils';

const OUTCOME_CLASS: Record<KeyRotationOutcome, string> = {
  success: 'border-chatroom-status-success/40 text-chatroom-status-success',
  failure: 'border-chatroom-status-error/40 text-chatroom-status-error',
  no_next: 'border-chatroom-status-warning/40 text-chatroom-status-warning',
};

export function KeyRotationsPanel({ view }: { view: KeyRotationView }) {
  return (
    <section
      aria-labelledby="ai-gateway-key-rotations-heading"
      className="flex min-w-0 flex-col border border-chatroom-border bg-chatroom-bg-secondary"
    >
      <div className="border-b border-chatroom-border px-3 py-2.5 sm:px-4">
        <div className="flex items-center justify-between gap-2">
          <h3
            id="ai-gateway-key-rotations-heading"
            className="text-sm font-semibold uppercase tracking-wider"
          >
            Key rotations
          </h3>
          <span
            className="font-mono text-xs font-semibold tabular-nums text-chatroom-text-primary"
            aria-label={`${view.total} key rotations`}
          >
            {view.total} total
          </span>
        </div>
        <p className="mt-0.5 text-xs text-chatroom-text-muted">
          Current daemon run only. Latest 100, newest first.
        </p>
      </div>
      {view.recent.length === 0 ? (
        <div
          role="status"
          className="flex min-h-28 flex-col gap-1 p-4 text-xs xl:h-[220px] xl:min-h-0"
        >
          <p className="text-chatroom-text-secondary">No key rotations yet.</p>
          <p className="text-chatroom-text-muted">
            Rotations appear here when a connection hits a rate limit or runs out of quota and the
            gateway moves it to the bottom of the model&apos;s precedence list.
          </p>
        </div>
      ) : (
        <ul
          tabIndex={0}
          aria-label="Recent key rotations"
          className="max-h-[260px] list-none divide-y divide-chatroom-border overflow-y-auto p-0 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 sm:max-h-[280px] xl:h-[220px] xl:max-h-[220px]"
        >
          {view.recent.map((event) => (
            <li key={event.id} className="flex flex-col gap-1.5 px-3 py-2.5 text-xs sm:px-4">
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-chatroom-text-muted">
                  <time
                    dateTime={event.at}
                    className="font-mono tabular-nums"
                    title={formatGatewayDateTime(event.at)}
                  >
                    {formatGatewayTime(event.at)}
                  </time>
                  <span
                    className="line-clamp-2 min-w-0 break-all font-mono text-chatroom-text-primary"
                    title={event.model}
                  >
                    {event.model}
                  </span>
                </div>
                <span
                  className={cn(
                    'inline-flex h-5 shrink-0 items-center border px-1.5 text-[10px] font-semibold uppercase tracking-wide',
                    OUTCOME_CLASS[event.outcome]
                  )}
                >
                  {formatKeyRotationOutcome(event.outcome)}
                </span>
              </div>
              <div className="font-mono text-[11px] text-chatroom-text-muted">
                {formatSessionLabel(event.sessionKey)}
              </div>
              <p className="text-xs text-chatroom-text-primary">
                <span className="break-words font-medium [overflow-wrap:anywhere]">
                  {event.connectionLabel}
                </span>{' '}
                <span className="text-chatroom-text-secondary">moved to the bottom</span>
              </p>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                <span className="font-semibold uppercase tracking-wide text-chatroom-status-warning">
                  {formatKeyRotationFailureKind(event.failureKind)}
                </span>
                <span className="text-chatroom-text-muted" aria-hidden="true">
                  ·
                </span>
                <span className="min-w-0 break-words [overflow-wrap:anywhere] text-chatroom-text-secondary">
                  {event.retryTargetLabel
                    ? `Retry target: ${event.retryTargetLabel}`
                    : 'Retry target: No next connection'}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
