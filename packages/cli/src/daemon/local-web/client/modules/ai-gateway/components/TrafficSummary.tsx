import type { TrafficSummaryView } from '../schemas';

export function TrafficSummary({ summary }: { summary: TrafficSummaryView }) {
  const counters = [
    { label: 'Total requests', value: summary.total },
    { label: 'First-attempt success', value: summary.firstAttemptSuccess },
    { label: 'Failover success', value: summary.failoverSuccess },
    { label: 'Failed requests', value: summary.failed },
  ];
  return (
    <section
      aria-labelledby="ai-gateway-traffic-heading"
      className="border border-chatroom-border bg-chatroom-bg-secondary"
    >
      <div className="border-b border-chatroom-border px-3 py-2.5 sm:px-4">
        <h3
          id="ai-gateway-traffic-heading"
          className="text-sm font-semibold uppercase tracking-wider"
        >
          Gateway traffic
        </h3>
        <p className="mt-0.5 text-xs text-chatroom-text-muted">
          Current daemon run only. Direct opencode-go traffic is not shown.
        </p>
      </div>
      <dl className="grid grid-cols-2 gap-2 p-3 sm:grid-cols-4 sm:gap-3 sm:p-4">
        {counters.map((counter) => (
          <div
            key={counter.label}
            className="flex min-w-0 flex-col gap-1 border border-chatroom-border bg-chatroom-bg-primary p-3"
          >
            <dt className="text-[10px] font-semibold uppercase tracking-wide text-chatroom-text-muted">
              {counter.label}
            </dt>
            <dd className="font-mono text-lg font-semibold tabular-nums text-chatroom-text-primary">
              {counter.value}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
