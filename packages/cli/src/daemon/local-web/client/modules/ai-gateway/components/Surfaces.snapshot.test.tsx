// @vitest-environment node
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { AIGatewayEmptyState } from './AIGatewayEmptyState';
import { AIGatewayErrorState } from './AIGatewayErrorState';
import { AIGatewayLoadingSkeleton } from './AIGatewayLoadingSkeleton';
import { ApplyPrecedenceDialogBody } from './ApplyPrecedenceDialog';
import type { ApplyPrecedencePlan } from './ApplyPrecedenceDialog';
import { ConnectionKeyCheckResult } from './ConnectionKeyCheckResult';
import { ConnectionStatusBadge } from './ConnectionStatusBadge';
import { FailoverEventsList } from './FailoverEventsList';
import { GatewayStatusBanner } from './GatewayStatusBanner';
import { KeyRotationsPanel } from './KeyRotationsPanel';
import { ModelPrecedenceCard } from './ModelPrecedenceCard';
import { PrecedenceFeedbackStrip } from './PrecedenceListEditor';
import { RecentTrafficList } from './RecentTrafficList';
import { TrafficSummary } from './TrafficSummary';

import { Dialog } from '@/components/ui/dialog';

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
    CircleX: makeIcon('CircleX'),
    Clock: makeIcon('Clock'),
    ArrowRight: makeIcon('ArrowRight'),
    Copy: makeIcon('Copy'),
    Check: makeIcon('Check'),
    ArrowUp: makeIcon('ArrowUp'),
    ArrowDown: makeIcon('ArrowDown'),
    GripVertical: makeIcon('GripVertical'),
    X: makeIcon('X'),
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

  it('AIGatewayEmptyState matches target markup', async () => {
    const html = renderToStaticMarkup(<AIGatewayEmptyState onAdd={() => {}} />);
    await expect(html).toMatchFileSnapshot('./__snapshots__/empty-state.html');
  });

  it('AIGatewayErrorState matches target markup', async () => {
    const html = renderToStaticMarkup(
      <AIGatewayErrorState
        title="Couldn't load AI Gateway"
        message="Failed to fetch gateway snapshot."
        isRetrying={false}
        onRetry={() => {}}
      />
    );
    await expect(html).toMatchFileSnapshot('./__snapshots__/error-state.html');
  });

  it('AIGatewayErrorState retrying matches target markup', async () => {
    const html = renderToStaticMarkup(
      <AIGatewayErrorState
        title="Gateway unavailable"
        message="EADDRINUSE"
        isRetrying
        onRetry={() => {}}
      />
    );
    await expect(html).toMatchFileSnapshot('./__snapshots__/error-state-retrying.html');
  });

  it('AIGatewayLoadingSkeleton matches target markup', async () => {
    const html = renderToStaticMarkup(<AIGatewayLoadingSkeleton />);
    await expect(html).toMatchFileSnapshot('./__snapshots__/loading-skeleton.html');
  });

  it('ConnectionKeyCheckResult valid matches target markup', async () => {
    const html = renderToStaticMarkup(
      <ConnectionKeyCheckResult
        check={{
          connectionId: 'c1',
          status: 'valid',
          startedAt: '2026-01-02T03:04:05.000Z',
          checkedAt: '2026-01-02T03:04:06.000Z',
          httpStatus: 200,
          reason: 'Key accepted',
        }}
      />
    );
    await expect(html).toMatchFileSnapshot('./__snapshots__/connection-key-check-valid.html');
  });

  it('ConnectionKeyCheckResult invalid matches target markup', async () => {
    const html = renderToStaticMarkup(
      <ConnectionKeyCheckResult
        check={{
          connectionId: 'c1',
          status: 'invalid',
          startedAt: '2026-01-02T03:04:05.000Z',
          checkedAt: '2026-01-02T03:04:06.000Z',
          httpStatus: 401,
          reason: 'Invalid API key (HTTP 401)',
        }}
      />
    );
    await expect(html).toMatchFileSnapshot('./__snapshots__/connection-key-check-invalid.html');
  });

  it('ConnectionKeyCheckResult rate limited matches target markup', async () => {
    const html = renderToStaticMarkup(
      <ConnectionKeyCheckResult
        check={{
          connectionId: 'c1',
          status: 'rate_limited',
          startedAt: '2026-01-02T03:04:05.000Z',
          checkedAt: '2026-01-02T03:04:06.000Z',
          httpStatus: 429,
          reason: 'Rate limited (HTTP 429)',
        }}
      />
    );
    await expect(html).toMatchFileSnapshot(
      './__snapshots__/connection-key-check-rate-limited.html'
    );
  });

  it('ConnectionKeyCheckResult could not verify matches target markup', async () => {
    const html = renderToStaticMarkup(
      <ConnectionKeyCheckResult
        check={{
          connectionId: 'c1',
          status: 'could_not_verify',
          startedAt: '2026-01-02T03:04:05.000Z',
          checkedAt: '2026-01-02T03:04:06.000Z',
          httpStatus: 500,
          reason: 'Upstream error (HTTP 500)',
        }}
      />
    );
    await expect(html).toMatchFileSnapshot(
      './__snapshots__/connection-key-check-could-not-verify.html'
    );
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

  it('KeyRotationsPanel empty matches target markup', async () => {
    const html = renderToStaticMarkup(<KeyRotationsPanel view={{ total: 0, recent: [] }} />);
    await expect(html).toMatchFileSnapshot('./__snapshots__/key-rotations-empty.html');
  });

  it('KeyRotationsPanel populated matches target markup', async () => {
    const html = renderToStaticMarkup(
      <KeyRotationsPanel
        view={{
          total: 3,
          recent: [
            {
              id: 'r1',
              at: '2026-01-02T03:04:05.000Z',
              model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
              sessionKey: '9f2a1c3d-aaaa-bbbb-cccc-000000000000',
              connectionId: 'c1',
              connectionLabel: 'Personal account',
              failureKind: 'rate_limit',
              retryTargetConnectionId: 'c2',
              retryTargetLabel: 'Work account',
              outcome: 'success',
            },
            {
              id: 'r2',
              at: '2026-01-02T03:03:58.000Z',
              model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
              connectionId: 'c2',
              connectionLabel: 'Work account',
              failureKind: 'quota',
              outcome: 'no_next',
            },
          ],
        }}
      />
    );
    await expect(html).toMatchFileSnapshot('./__snapshots__/key-rotations-populated.html');
  });

  it('TrafficSummary zero matches target markup', async () => {
    const html = renderToStaticMarkup(
      <TrafficSummary
        summary={{ total: 0, firstAttemptSuccess: 0, failoverSuccess: 0, failed: 0 }}
      />
    );
    await expect(html).toMatchFileSnapshot('./__snapshots__/traffic-summary-zero.html');
  });

  it('TrafficSummary populated matches target markup', async () => {
    const html = renderToStaticMarkup(
      <TrafficSummary
        summary={{ total: 12, firstAttemptSuccess: 9, failoverSuccess: 1, failed: 2 }}
      />
    );
    await expect(html).toMatchFileSnapshot('./__snapshots__/traffic-summary-populated.html');
  });

  it('RecentTrafficList empty matches target markup', async () => {
    const html = renderToStaticMarkup(<RecentTrafficList entries={[]} />);
    await expect(html).toMatchFileSnapshot('./__snapshots__/recent-traffic-empty.html');
  });

  it('ApplyPrecedenceDialog idle matches target markup', async () => {
    const plan: ApplyPrecedencePlan = {
      sourceBaseModel: 'deepseek-v4.1-flash-with-a-very-long-model-name-for-wrapping',
      sourceModel:
        'chatroom-local-ai-gateway/deepseek-v4.1-flash-with-a-very-long-model-name-for-wrapping',
      sourceConnectionIds: ['c1', 'c2'],
      targetBaseModels: ['m2', 'm3', 'm4'],
      targetModels: [
        'chatroom-local-ai-gateway/m2',
        'chatroom-local-ai-gateway/m3',
        'chatroom-local-ai-gateway/m4',
      ],
      overwrittenCount: 2,
      newlyConfiguredCount: 1,
      unchangedCount: 1,
      changedCount: 3,
    };
    const html = renderToStaticMarkup(
      <Dialog open>
        <ApplyPrecedenceDialogBody
          pending={false}
          onCancel={() => {}}
          onConfirm={() => {}}
          plan={plan}
        />
      </Dialog>
    );
    await expect(html).toMatchFileSnapshot('./__snapshots__/apply-precedence-dialog-idle.html');
  });

  it('ApplyPrecedenceDialog pending matches target markup', async () => {
    const plan: ApplyPrecedencePlan = {
      sourceBaseModel: 'deepseek-v4.1-flash',
      sourceModel: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
      sourceConnectionIds: ['c1', 'c2'],
      targetBaseModels: ['m2', 'm3'],
      targetModels: ['chatroom-local-ai-gateway/m2', 'chatroom-local-ai-gateway/m3'],
      overwrittenCount: 1,
      newlyConfiguredCount: 1,
      unchangedCount: 0,
      changedCount: 2,
    };
    const html = renderToStaticMarkup(
      <Dialog open>
        <ApplyPrecedenceDialogBody pending onCancel={() => {}} onConfirm={() => {}} plan={plan} />
      </Dialog>
    );
    await expect(html).toMatchFileSnapshot('./__snapshots__/apply-precedence-dialog-pending.html');
  });

  it('ModelPrecedenceCard configured Apply action matches target markup', async () => {
    const connections = [
      {
        id: 'c1',
        label: 'Personal account',
        maskedKey: '••••abcd',
        enabled: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'c2',
        label: 'Work account',
        maskedKey: '••••wxyz',
        enabled: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    const connectionsById = new Map(connections.map((connection) => [connection.id, connection]));
    const html = renderToStaticMarkup(
      <ModelPrecedenceCard
        model={{
          baseModel: 'deepseek-v4.1-flash',
          model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
          variants: [
            'chatroom-local-ai-gateway/deepseek-v4.1-flash',
            'chatroom-local-ai-gateway/deepseek-v4.1-flash[reasoning=high]',
          ],
          connectionIds: ['c1', 'c2'],
        }}
        connections={connections}
        connectionsById={connectionsById}
        onSetPrecedence={async () => ({ ok: true, data: { model: 'm', connectionIds: [] } })}
        applyInProgress={false}
        hasOtherModels
        otherModelsMatch={false}
        onApplyToAll={() => {}}
      />
    );
    await expect(html).toMatchFileSnapshot(
      './__snapshots__/model-precedence-card-apply-enabled.html'
    );
  });

  it('ModelPrecedenceCard Apply disabled reason matches target markup', async () => {
    const connections = [
      {
        id: 'c1',
        label: 'Personal account',
        maskedKey: '••••abcd',
        enabled: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    const connectionsById = new Map(connections.map((connection) => [connection.id, connection]));
    const html = renderToStaticMarkup(
      <ModelPrecedenceCard
        model={{
          baseModel: 'deepseek-v4.1-flash',
          model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
          variants: ['chatroom-local-ai-gateway/deepseek-v4.1-flash'],
          connectionIds: ['c1'],
        }}
        connections={connections}
        connectionsById={connectionsById}
        onSetPrecedence={async () => ({ ok: true, data: { model: 'm', connectionIds: [] } })}
        applyInProgress={false}
        hasOtherModels
        otherModelsMatch
        onApplyToAll={() => {}}
      />
    );
    await expect(html).toMatchFileSnapshot(
      './__snapshots__/model-precedence-card-apply-disabled.html'
    );
  });

  it('PrecedenceFeedbackStrip applied matches target markup', async () => {
    const html = renderToStaticMarkup(
      <PrecedenceFeedbackStrip
        feedback={{
          kind: 'applied',
          sourceModel: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
        }}
        onRetry={() => {}}
      />
    );
    await expect(html).toMatchFileSnapshot('./__snapshots__/precedence-feedback-applied.html');
  });

  it('RecentTrafficList populated matches target markup', async () => {
    const html = renderToStaticMarkup(
      <RecentTrafficList
        entries={[
          {
            id: 't1',
            at: '2026-01-02T03:04:05.000Z',
            model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
            sessionKey: '9f2a1c3d-aaaa-bbbb-cccc-000000000000',
            outcome: 'success',
            attempts: [
              {
                connectionId: 'c1',
                label: 'Personal account',
                kind: 'rate_limit',
                status: 429,
              },
              { connectionId: 'c2', label: 'Work account', status: 200 },
            ],
            httpStatus: 200,
            latencyMs: 842,
          },
          {
            id: 't2',
            at: '2026-01-02T03:03:58.000Z',
            model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
            outcome: 'all_failed',
            attempts: [
              {
                connectionId: 'c1',
                label: 'Personal account',
                kind: 'rate_limit',
                status: 429,
              },
              {
                connectionId: 'c2',
                label: 'Work account',
                kind: 'quota',
                status: 429,
              },
            ],
            failureKind: 'quota',
            httpStatus: 503,
            latencyMs: 405,
          },
        ]}
      />
    );
    await expect(html).toMatchFileSnapshot('./__snapshots__/recent-traffic-populated.html');
  });
});
