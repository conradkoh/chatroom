// @vitest-environment node
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { AiGatewayEmptyState } from './AiGatewayEmptyState';
import { AiGatewayErrorState } from './AiGatewayErrorState';
import { AiGatewayLoadingSkeleton } from './AiGatewayLoadingSkeleton';
import { ConnectionStatusBadge } from './ConnectionStatusBadge';
import { FailoverEventsList } from './FailoverEventsList';
import { GatewayStatusBanner } from './GatewayStatusBanner';

vi.mock('lucide-react', () => {
  const makeIcon = (name: string) => {
    return function MockIcon(props: Record<string, unknown>) {
      return (
        <svg
          data-icon={name}
          className={props.className as string | undefined}
          aria-hidden={props['aria-hidden'] as boolean | undefined}
        />
      );
    };
  };
  return {
    AlertCircle: makeIcon('AlertCircle'),
    RefreshCw: makeIcon('RefreshCw'),
    Loader2: makeIcon('Loader2'),
    Waypoints: makeIcon('Waypoints'),
    Plus: makeIcon('Plus'),
    CircleCheck: makeIcon('CircleCheck'),
    Clock: makeIcon('Clock'),
    ArrowRight: makeIcon('ArrowRight'),
  };
});

vi.mock('@/lib/format-local-timestamp', () => ({
  formatLocalLogTime: (ms: number) => `TIME(${ms})`,
  formatLocalLogDateTime: (ms: number) => `DATETIME(${ms})`,
}));

describe('AI Gateway surface snapshots', () => {
  it('GatewayStatusBanner matches target markup', async () => {
    const html = renderToStaticMarkup(<GatewayStatusBanner port={41234} />);
    await expect(html).toMatchFileSnapshot('./__snapshots__/gateway-status-banner.html');
  });

  it('AiGatewayEmptyState matches target markup', async () => {
    const html = renderToStaticMarkup(<AiGatewayEmptyState onAdd={() => {}} />);
    await expect(html).toMatchFileSnapshot('./__snapshots__/empty-state.html');
  });

  it('AiGatewayErrorState matches target markup', async () => {
    const html = renderToStaticMarkup(
      <AiGatewayErrorState
        title="Couldn't load AI Gateway"
        message="Failed to fetch gateway snapshot."
        isRetrying={false}
        onRetry={() => {}}
      />
    );
    await expect(html).toMatchFileSnapshot('./__snapshots__/error-state.html');
  });

  it('AiGatewayErrorState retrying matches target markup', async () => {
    const html = renderToStaticMarkup(
      <AiGatewayErrorState
        title="Gateway unavailable"
        message="EADDRINUSE"
        isRetrying
        onRetry={() => {}}
      />
    );
    await expect(html).toMatchFileSnapshot('./__snapshots__/error-state-retrying.html');
  });

  it('AiGatewayLoadingSkeleton matches target markup', async () => {
    const html = renderToStaticMarkup(<AiGatewayLoadingSkeleton />);
    await expect(html).toMatchFileSnapshot('./__snapshots__/loading-skeleton.html');
  });

  it('ConnectionStatusBadge ready matches target markup', async () => {
    const html = renderToStaticMarkup(<ConnectionStatusBadge status={undefined} />);
    await expect(html).toMatchFileSnapshot('./__snapshots__/status-badge-ready.html');
  });

  it('ConnectionStatusBadge cooling down matches target markup', async () => {
    const html = renderToStaticMarkup(
      <ConnectionStatusBadge
        status={{
          connectionId: 'c1',
          health: 'cooling_down',
          lastFailureKind: 'rate_limit',
          lastFailureReason: 'Too many requests',
          lastFailureAt: '2026-01-02T03:04:05.000Z',
          cooldownUntil: '2026-01-02T03:09:05.000Z',
        }}
      />
    );
    await expect(html).toMatchFileSnapshot('./__snapshots__/status-badge-cooling.html');
  });

  it('ConnectionStatusBadge error matches target markup', async () => {
    const html = renderToStaticMarkup(
      <ConnectionStatusBadge
        status={{
          connectionId: 'c1',
          health: 'error',
          lastFailureKind: 'auth',
          lastFailureReason: 'Invalid key',
          lastFailureAt: '2026-01-02T03:04:05.000Z',
        }}
      />
    );
    await expect(html).toMatchFileSnapshot('./__snapshots__/status-badge-error.html');
  });

  it('FailoverEventsList empty matches target markup', async () => {
    const html = renderToStaticMarkup(<FailoverEventsList events={[]} />);
    await expect(html).toMatchFileSnapshot('./__snapshots__/failover-events-empty.html');
  });

  it('FailoverEventsList with event matches target markup', async () => {
    const html = renderToStaticMarkup(
      <FailoverEventsList
        events={[
          {
            id: 'e1',
            at: '2026-01-02T03:04:05.000Z',
            model: 'deepseek-v4.1-flash',
            sessionKey: '9f2a1c3d-aaaa-bbbb-cccc-000000000000',
            fromConnectionId: 'c1',
            fromLabel: 'Personal account',
            toConnectionId: 'c2',
            toLabel: 'Work account',
            kind: 'rate_limit',
          },
        ]}
      />
    );
    await expect(html).toMatchFileSnapshot('./__snapshots__/failover-events-list.html');
  });
});
