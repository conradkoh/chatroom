// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RecentTrafficList } from './RecentTrafficList';
import type { TrafficEntryView } from '../schemas';

vi.mock('@/lib/format-local-timestamp', () => ({
  formatLocalLogTime: (ms: number) => `TIME(${ms})`,
  formatLocalLogDateTime: (ms: number) => `DATETIME(${ms})`,
}));

const at = '2026-01-02T03:04:05.000Z';

const fullEntry: TrafficEntryView = {
  id: 't1',
  at,
  model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
  sessionKey: '9f2a1c3d-aaaa-bbbb-cccc-000000000000',
  outcome: 'success',
  attempts: [
    { connectionId: 'c1', label: 'Personal account', kind: 'rate_limit', status: 429 },
    { connectionId: 'c2', label: 'Work account', status: 200 },
  ],
  httpStatus: 200,
  latencyMs: 842,
};

afterEach(() => {
  cleanup();
});

describe('RecentTrafficList', () => {
  it('renders the empty status without a list', () => {
    const { container } = render(<RecentTrafficList entries={[]} />);

    const status = screen.getByRole('status');
    expect(status.textContent).toContain('No gateway requests yet.');
    expect(status.textContent).toContain(
      'Requests appear here when a session uses a chatroom-local-ai-gateway/<model> model. Direct opencode-go traffic does not go through the gateway and is not shown.'
    );
    expect(screen.queryByRole('list', { name: 'Recent gateway traffic' })).toBeNull();
    expect(container.querySelector('ul')).toBeNull();
    expect(screen.getByText('Recent traffic')).toBeTruthy();
    expect(screen.getByText('Latest 100 requests, newest first.')).toBeTruthy();
    expect(screen.getByText('0')).toBeTruthy();
  });

  it('renders the bounded scrollable list with contract fields only', () => {
    render(<RecentTrafficList entries={[fullEntry]} />);

    const list = screen.getByRole('list', { name: 'Recent gateway traffic' });
    expect(list.tagName).toBe('UL');
    expect(list.getAttribute('tabindex')).toBe('0');
    expect(list.className).toContain('max-h-[360px]');
    expect(list.className).toContain('overflow-y-auto');
    expect(list.className).toContain('xl:max-h-[320px]');
    expect(screen.getByText('1')).toBeTruthy();

    const rows = Array.from(list.children).filter(
      (child): child is HTMLElement => child.tagName === 'LI'
    );
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.className).toContain('min-h-24');

    const time = row.querySelector('time');
    expect(time?.getAttribute('dateTime')).toBe(at);
    expect(time?.getAttribute('title')).toBe('DATETIME(1767323045000)');
    expect(time?.textContent).toBe('TIME(1767323045000)');
    expect(row.textContent).toContain('842 ms');
    expect(row.textContent).toContain('HTTP 200');

    const outcomePill = within(row).getByText('Success');
    expect(outcomePill.className).toContain('border-chatroom-status-success/40');
    expect(outcomePill.className).toContain('text-chatroom-status-success');

    const model = within(row).getByText('chatroom-local-ai-gateway/deepseek-v4.1-flash');
    expect(model.className).toContain('break-all');
    expect(model.className).toContain('line-clamp-2');
    expect(model.getAttribute('title')).toBe('chatroom-local-ai-gateway/deepseek-v4.1-flash');
    expect(row.textContent).toContain('Session 9f2a1c3d');
    expect(document.body.textContent).not.toContain('9f2a1c3d-aaaa-bbbb-cccc-000000000000');

    const attempts = screen.getByRole('list', {
      name: 'Connection attempts for chatroom-local-ai-gateway/deepseek-v4.1-flash',
    });
    expect(attempts.tagName).toBe('OL');
    const attemptItems = within(attempts).getAllByRole('listitem');
    expect(attemptItems).toHaveLength(2);
    expect(attemptItems[0]?.textContent).toContain('1. Personal account');
    expect(attemptItems[0]?.textContent).toContain('Rate limit');
    expect(attemptItems[0]?.textContent).toContain('HTTP 429');
    expect(attemptItems[1]?.textContent).toContain('2. Work account');
    expect(attemptItems[1]?.textContent).toContain('HTTP 200');
    expect(attempts.querySelectorAll('svg')).toHaveLength(1);
  });

  it('renders exact outcome classes for every outcome', () => {
    const outcomes: TrafficEntryView['outcome'][] = [
      'success',
      'failover_success',
      'all_failed',
      'unconfigured',
      'client_error',
      'aborted',
    ];
    render(
      <RecentTrafficList
        entries={outcomes.map((outcome, index) => ({
          id: `t-${outcome}`,
          at,
          model: `model-${index}`,
          outcome,
          attempts: [],
          latencyMs: index,
        }))}
      />
    );

    const labels: Record<TrafficEntryView['outcome'], string> = {
      success: 'Success',
      failover_success: 'Failover success',
      all_failed: 'Failed',
      unconfigured: 'Unconfigured',
      client_error: 'Client error',
      aborted: 'Client cancelled',
    };
    const classes: Record<TrafficEntryView['outcome'], string[]> = {
      success: ['border-chatroom-status-success/40', 'text-chatroom-status-success'],
      failover_success: ['border-chatroom-status-success/40', 'text-chatroom-status-success'],
      all_failed: ['border-chatroom-status-error/40', 'text-chatroom-status-error'],
      client_error: ['border-chatroom-status-error/40', 'text-chatroom-status-error'],
      unconfigured: ['border-chatroom-status-warning/40', 'text-chatroom-status-warning'],
      aborted: ['border-chatroom-border', 'text-chatroom-text-muted'],
    };

    for (const outcome of outcomes) {
      const pill = screen.getByText(labels[outcome]);
      for (const className of classes[outcome]) {
        expect(pill.className).toContain(className);
      }
    }
  });

  it('renders failure kind and no attempts list for entries without attempts', () => {
    render(
      <RecentTrafficList
        entries={[
          {
            id: 't-failed',
            at,
            model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
            outcome: 'all_failed',
            attempts: [],
            failureKind: 'quota',
            httpStatus: 503,
            latencyMs: 405,
          },
          {
            id: 't-unconfigured',
            at,
            model: 'chatroom-local-ai-gateway/gpt-5-mini',
            outcome: 'unconfigured',
            attempts: [],
            httpStatus: 400,
            latencyMs: 12,
          },
        ]}
      />
    );

    expect(screen.getByText('Failure: Quota exhausted')).toBeTruthy();
    expect(screen.getByText('Failed')).toBeTruthy();
    expect(screen.getByText('Unconfigured')).toBeTruthy();
    expect(screen.queryByRole('list', { name: /Connection attempts for/ })).toBeNull();
    expect(screen.getByText('HTTP 503')).toBeTruthy();
    expect(screen.getByText('HTTP 400')).toBeTruthy();
  });

  it('wraps long model ids and labels inside the list', () => {
    const longModel = `chatroom-local-ai-gateway/${'m'.repeat(55)}`;
    const longLabel = 'L'.repeat(80);
    render(
      <RecentTrafficList
        entries={[
          {
            id: 't-long',
            at,
            model: longModel,
            outcome: 'failover_success',
            attempts: [
              { connectionId: 'c1', label: longLabel, kind: 'overload', status: 503 },
              { connectionId: 'c2', label: 'Backup', status: 200 },
            ],
            httpStatus: 200,
            latencyMs: 1200,
          },
        ]}
      />
    );

    const model = screen.getByText(longModel);
    expect(model.className).toContain('break-all');
    expect(model.getAttribute('title')).toBe(longModel);
    const attempts = document.querySelector('ol[aria-label^="Connection attempts for"]');
    expect(attempts?.textContent).toContain(longLabel);
    expect(attempts?.querySelector('.break-words')).toBeTruthy();
  });

  it('does not render non-contract secret fields even if present on the object', () => {
    const unsafe = {
      ...fullEntry,
      apiKey: 'sk-super-secret',
      prompt: 'secret prompt text',
      authorization: 'Bearer gateway-token',
      responseBody: 'secret response body',
    } as TrafficEntryView;
    render(<RecentTrafficList entries={[unsafe]} />);

    const text = document.body.textContent ?? '';
    expect(text).not.toContain('sk-super-secret');
    expect(text).not.toContain('secret prompt text');
    expect(text).not.toContain('Bearer gateway-token');
    expect(text).not.toContain('secret response body');
  });
});
