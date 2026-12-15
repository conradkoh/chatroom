import { ArrowRight } from 'lucide-react';

import {
  formatFailureKind,
  formatGatewayDateTime,
  formatGatewayTime,
  formatSessionLabel,
} from '../format';
import type { FailoverEventView } from '../schemas';

export function FailoverEventsList({ events }: { events: FailoverEventView[] }) {
  return (
    <section className="flex min-w-0 flex-col border border-chatroom-border bg-chatroom-bg-secondary xl:sticky xl:top-6 xl:self-start">
      <div className="border-b border-chatroom-border px-3 py-2.5 sm:px-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold uppercase tracking-wider">Recent failover events</h3>
          <span className="font-mono text-xs tabular-nums text-chatroom-text-muted">
            {events.length}
          </span>
        </div>
        <p className="mt-0.5 text-xs text-chatroom-text-muted">Current daemon run only.</p>
      </div>
      {events.length === 0 ? (
        <div role="status" className="flex min-h-24 flex-col gap-1 p-4 text-xs">
          <p className="text-chatroom-text-secondary">No failover events yet.</p>
          <p className="text-chatroom-text-muted">
            Events appear here when a connection fails and the gateway retries on the next
            connection.
          </p>
        </div>
      ) : (
        <ul
          tabIndex={0}
          aria-label="Recent failover events"
          className="max-h-[360px] divide-y divide-chatroom-border overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 sm:max-h-[420px]"
        >
          {events.map((event) => (
            <li key={event.id} className="flex flex-col gap-1 px-3 py-2 text-xs sm:px-4">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-chatroom-text-muted">
                <span className="font-mono tabular-nums" title={formatGatewayDateTime(event.at)}>
                  {formatGatewayTime(event.at)}
                </span>
                <span className="min-w-0 break-all font-mono text-chatroom-text-primary">
                  {event.model}
                </span>
              </div>
              <div className="font-mono text-chatroom-text-muted">
                {formatSessionLabel(event.sessionKey)}
              </div>
              <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5 text-chatroom-text-secondary">
                <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                  {event.fromLabel}
                </span>
                <ArrowRight
                  className="size-3 shrink-0 text-chatroom-text-muted"
                  aria-hidden="true"
                />
                <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                  {event.toLabel}
                </span>
              </div>
              <span className="text-[10px] font-medium uppercase tracking-wide text-chatroom-status-warning">
                {formatFailureKind(event.kind)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
