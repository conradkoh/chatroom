import { ArrowRight } from 'lucide-react';

import {
  formatFailureKind,
  formatGatewayDateTime,
  formatGatewayTime,
  formatLatency,
  formatSessionLabel,
  formatTrafficOutcome,
} from '../format';
import type { TrafficEntryView } from '../schemas';

import { cn } from '@/lib/utils';

const OUTCOME_CLASS: Record<TrafficEntryView['outcome'], string> = {
  success: 'border-chatroom-status-success/40 text-chatroom-status-success',
  failover_success: 'border-chatroom-status-success/40 text-chatroom-status-success',
  all_failed: 'border-chatroom-status-error/40 text-chatroom-status-error',
  client_error: 'border-chatroom-status-error/40 text-chatroom-status-error',
  unconfigured: 'border-chatroom-status-warning/40 text-chatroom-status-warning',
  aborted: 'border-chatroom-border text-chatroom-text-muted',
};

export function RecentTrafficList({ entries }: { entries: TrafficEntryView[] }) {
  return (
    <section className="flex min-w-0 flex-col border border-chatroom-border bg-chatroom-bg-secondary">
      <div className="border-b border-chatroom-border px-3 py-2.5 sm:px-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold uppercase tracking-wider">Recent traffic</h3>
          <span className="font-mono text-xs tabular-nums text-chatroom-text-muted">
            {entries.length}
          </span>
        </div>
        <p className="mt-0.5 text-xs text-chatroom-text-muted">
          Latest 100 requests, newest first.
        </p>
      </div>
      {entries.length === 0 ? (
        <div role="status" className="flex min-h-28 flex-col gap-1 p-4 text-xs">
          <p className="text-chatroom-text-secondary">No gateway requests yet.</p>
          <p className="text-chatroom-text-muted">
            Requests appear here when a session uses a chatroom-local-ai-gateway/&lt;model&gt;
            model. Direct opencode-go traffic does not go through the gateway and is not shown.
          </p>
        </div>
      ) : (
        <ul
          tabIndex={0}
          aria-label="Recent gateway traffic"
          className="max-h-[360px] list-none divide-y divide-chatroom-border overflow-y-auto p-0 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 sm:max-h-[420px] xl:max-h-[320px]"
        >
          {entries.map((entry) => (
            <li
              key={entry.id}
              className="flex min-h-24 flex-col gap-1.5 px-3 py-2.5 text-xs sm:px-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-chatroom-text-muted">
                  <time
                    dateTime={entry.at}
                    className="font-mono tabular-nums"
                    title={formatGatewayDateTime(entry.at)}
                  >
                    {formatGatewayTime(entry.at)}
                  </time>
                  <span className="font-mono tabular-nums">{formatLatency(entry.latencyMs)}</span>
                  {entry.httpStatus !== undefined ? (
                    <span className="font-mono tabular-nums">{`HTTP ${entry.httpStatus}`}</span>
                  ) : null}
                </div>
                <span
                  className={cn(
                    'inline-flex h-5 shrink-0 items-center border px-1.5 text-[10px] font-semibold uppercase tracking-wide',
                    OUTCOME_CLASS[entry.outcome]
                  )}
                >
                  {formatTrafficOutcome(entry.outcome)}
                </span>
              </div>
              <div className="flex flex-col gap-0.5">
                <p
                  className="line-clamp-2 break-all font-mono text-xs text-chatroom-text-primary"
                  title={entry.model}
                >
                  {entry.model}
                </p>
                <p className="font-mono text-[11px] text-chatroom-text-muted">
                  {formatSessionLabel(entry.sessionKey)}
                </p>
              </div>
              {entry.attempts.length > 0 ? (
                <ol
                  aria-label={`Connection attempts for ${entry.model}`}
                  className="flex list-none flex-wrap items-center gap-x-1 gap-y-0.5 p-0 text-[11px] text-chatroom-text-secondary"
                >
                  {entry.attempts.map((attempt, index) => (
                    <li
                      key={`${attempt.connectionId}-${index}`}
                      className="flex min-w-0 items-center gap-1"
                    >
                      {index > 0 ? (
                        <ArrowRight
                          className="size-3 shrink-0 text-chatroom-text-muted"
                          aria-hidden="true"
                        />
                      ) : null}
                      <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                        <span className="font-mono tabular-nums text-chatroom-text-muted">
                          {index + 1}.
                        </span>{' '}
                        {attempt.label}
                        {attempt.kind ? (
                          <span className="text-chatroom-status-warning">
                            {' '}
                            · {formatFailureKind(attempt.kind)}
                          </span>
                        ) : null}
                        {attempt.status !== undefined ? (
                          <span className="font-mono tabular-nums text-chatroom-text-muted">
                            {' '}
                            · HTTP {attempt.status}
                          </span>
                        ) : null}
                      </span>
                    </li>
                  ))}
                </ol>
              ) : null}
              {entry.failureKind ? (
                <p className="text-[10px] font-semibold uppercase tracking-wide text-chatroom-status-error">
                  Failure: {formatFailureKind(entry.failureKind)}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
