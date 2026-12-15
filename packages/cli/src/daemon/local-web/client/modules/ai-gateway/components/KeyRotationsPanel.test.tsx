// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { KeyRotationsPanel } from './KeyRotationsPanel';
import type { KeyRotationEventView, KeyRotationView } from '../schemas';

vi.mock('@/lib/format-local-timestamp', () => ({
  formatLocalLogTime: (ms: number) => `TIME(${ms})`,
  formatLocalLogDateTime: (ms: number) => `DATETIME(${ms})`,
}));

const at = '2026-01-02T03:04:05.000Z';
const atMs = 1767323045000;

function makeEvent(
  id: string,
  overrides: Partial<KeyRotationEventView> = {}
): KeyRotationEventView {
  return {
    id,
    at,
    model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
    sessionKey: '9f2a1c3d-aaaa-bbbb-cccc-000000000000',
    connectionId: 'c1',
    connectionLabel: 'Personal account',
    failureKind: 'rate_limit',
    retryTargetConnectionId: 'c2',
    retryTargetLabel: 'Work account',
    outcome: 'success',
    ...overrides,
  };
}

function view(events: KeyRotationEventView[], total = events.length): KeyRotationView {
  return { total, recent: events };
}

afterEach(() => {
  cleanup();
});

describe('KeyRotationsPanel', () => {
  it('renders the empty state with heading, counter, subtitle, and status copy', () => {
    const { container } = render(<KeyRotationsPanel view={view([], 0)} />);

    expect(screen.getByRole('heading', { name: 'Key rotations' })).toBeTruthy();
    const counter = screen.getByText('0 total');
    expect(counter.getAttribute('aria-label')).toBe('0 key rotations');
    expect(counter.className).toContain('tabular-nums');
    expect(screen.getByText('Current daemon run only. Latest 100, newest first.')).toBeTruthy();

    const status = screen.getByRole('status');
    expect(status.textContent).toContain('No key rotations yet.');
    expect(status.textContent).toContain(
      "Rotations appear here when a connection hits a rate limit or runs out of quota and the gateway moves it to the bottom of the model's precedence list."
    );
    expect(status.className).toContain('min-h-28');
    expect(status.className).toContain('xl:h-[220px]');
    expect(screen.queryByRole('list', { name: 'Recent key rotations' })).toBeNull();
    expect(container.querySelector('ul')).toBeNull();
  });

  it('renders populated rows newest first with labels, tokens, targets, and scroll region', () => {
    const longLabel =
      'A very long connection label that exceeds eighty characters in total for testing wrapping';
    render(
      <KeyRotationsPanel
        view={view(
          [
            makeEvent('r3', {
              connectionLabel: longLabel,
              failureKind: 'quota',
              outcome: 'failure',
              retryTargetConnectionId: 'c2',
              retryTargetLabel: 'Work account',
            }),
            makeEvent('r2', {
              connectionLabel: 'Work account',
              outcome: 'no_next',
              retryTargetConnectionId: undefined,
              retryTargetLabel: undefined,
            }),
            makeEvent('r1'),
          ],
          3
        )}
      />
    );

    const counter = screen.getByText('3 total');
    expect(counter.getAttribute('aria-label')).toBe('3 key rotations');

    const list = screen.getByRole('list', { name: 'Recent key rotations' });
    expect(list.tagName).toBe('UL');
    expect(list.getAttribute('tabindex')).toBe('0');
    expect(list.className).toContain('max-h-[260px]');
    expect(list.className).toContain('sm:max-h-[280px]');
    expect(list.className).toContain('xl:h-[220px]');
    expect(list.className).toContain('xl:max-h-[220px]');
    expect(list.className).toContain('overflow-y-auto');

    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[0]!.textContent).toContain(longLabel);
    expect(rows[0]!.textContent).toContain('Exhausted');
    expect(rows[0]!.textContent).toContain('Retry target: Work account');
    expect(rows[0]!.textContent).toContain('Failed');
    const longLabelSpan = within(rows[0]!).getByText(longLabel);
    expect(longLabelSpan.className).toContain('break-words');
    expect(longLabelSpan.className).toContain('[overflow-wrap:anywhere]');

    const failedPill = within(rows[0]!).getByText('Failed');
    expect(failedPill.className).toContain('border-chatroom-status-error/40');
    expect(failedPill.className).toContain('text-chatroom-status-error');

    expect(rows[1]!.textContent).toContain('Retry target: No next connection');
    expect(rows[1]!.textContent).toContain('No next connection');
    expect(rows[1]!.textContent).toContain('Rate limit');
    const noNextPill = within(rows[1]!)
      .getAllByText('No next connection')
      .find((element) => element.className.includes('border-chatroom-status-warning/40'));
    expect(noNextPill?.className).toContain('text-chatroom-status-warning');

    expect(rows[2]!.textContent).toContain('Succeeded');
    expect(rows[2]!.textContent).toContain('Retry target: Work account');
    const successPill = within(rows[2]!).getByText('Succeeded');
    expect(successPill.className).toContain('border-chatroom-status-success/40');
    expect(successPill.className).toContain('text-chatroom-status-success');

    const time = rows[2]!.querySelector('time');
    expect(time?.getAttribute('datetime')).toBe(at);
    expect(time?.getAttribute('title')).toBe(`DATETIME(${atMs})`);
    expect(time?.textContent).toBe(`TIME(${atMs})`);

    const model = within(rows[2]!).getByText('chatroom-local-ai-gateway/deepseek-v4.1-flash');
    expect(model.className).toContain('line-clamp-2');
    expect(model.className).toContain('break-all');
    expect(model.getAttribute('title')).toBe('chatroom-local-ai-gateway/deepseek-v4.1-flash');

    expect(rows[2]!.textContent).toContain('Session 9f2a1c3d');
    expect(rows[2]!.textContent).toContain('Personal account');
    expect(rows[2]!.textContent).toContain('moved to the bottom');
    expect(rows[2]!.textContent).toContain('Rate limit');
    expect(rows[2]!.textContent).toContain('Retry target: Work account');
    expect(document.body.textContent).not.toContain('9f2a1c3d-aaaa-bbbb-cccc-000000000000');
  });

  it('renders missing session labels as No session', () => {
    render(<KeyRotationsPanel view={view([makeEvent('r1', { sessionKey: undefined })], 1)} />);
    expect(screen.getByText('No session')).toBeTruthy();
  });
});
