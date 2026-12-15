// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConnectionKeyCheckResult } from './ConnectionKeyCheckResult';
import type { KeyCheckEntryView } from '../schemas';

vi.mock('@/lib/format-local-timestamp', () => ({
  formatLocalLogTime: (ms: number) => `TIME(${ms})`,
  formatLocalLogDateTime: (ms: number) => `DATETIME(${ms})`,
}));

const checkedAt = '2026-01-02T03:04:05.000Z';
const checkedAtMs = 1767323045000;

function makeCheck(overrides: Partial<KeyCheckEntryView> = {}): KeyCheckEntryView {
  return {
    connectionId: 'c1',
    status: 'valid',
    startedAt: '2026-01-02T03:04:04.000Z',
    checkedAt,
    httpStatus: 200,
    reason: 'Key accepted',
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
});

describe('ConnectionKeyCheckResult', () => {
  it('renders nothing while checking', () => {
    const { container } = render(
      <ConnectionKeyCheckResult check={makeCheck({ status: 'checking', checkedAt: undefined })} />
    );
    expect(container.innerHTML).toBe('');
  });

  it('renders a valid result with success tokens, icon, checked time, HTTP status, and reason', () => {
    render(<ConnectionKeyCheckResult check={makeCheck()} />);

    const strip = screen.getByRole('status');
    expect(strip.getAttribute('aria-live')).toBe('polite');
    expect(strip.className).toContain('border-chatroom-border');
    expect(strip.className).toContain('bg-chatroom-bg-secondary');

    const badge = screen.getByText('Valid');
    expect(badge.className).toContain('border-chatroom-status-success/40');
    expect(badge.className).toContain('text-chatroom-status-success');
    expect(badge.querySelector('svg')).toBeTruthy();

    const time = screen.getByText(`Checked TIME(${checkedAtMs})`);
    expect(time.getAttribute('title')).toBe(`DATETIME(${checkedAtMs})`);
    expect(screen.getByText('HTTP 200')).toBeTruthy();
    expect(screen.getByText('Key accepted')).toBeTruthy();
  });

  it('renders invalid key with error tokens and hides a duplicate HTTP status in the reason', () => {
    render(
      <ConnectionKeyCheckResult
        check={makeCheck({
          status: 'invalid',
          httpStatus: 401,
          reason: 'Invalid API key (HTTP 401)',
        })}
      />
    );

    const badge = screen.getByText('Invalid key');
    expect(badge.className).toContain('border-chatroom-status-error/40');
    expect(badge.className).toContain('text-chatroom-status-error');
    expect(screen.queryByText('HTTP 401')).toBeNull();
    const reason = screen.getByText('Invalid API key (HTTP 401)');
    expect(reason.className).toContain('line-clamp-2');
    expect(reason.getAttribute('title')).toBe('Invalid API key (HTTP 401)');
  });

  it('renders rate limited with warning tokens, static copy before the reason, and HTTP dedupe', () => {
    render(
      <ConnectionKeyCheckResult
        check={makeCheck({
          status: 'rate_limited',
          httpStatus: 429,
          reason: 'Rate limited (HTTP 429)',
        })}
      />
    );

    const badge = screen.getByText('Rate limited or exhausted');
    expect(badge.className).toContain('border-chatroom-status-warning/40');
    expect(badge.className).toContain('text-chatroom-status-warning');
    expect(screen.queryByText('HTTP 429')).toBeNull();
    const reason = screen.getByText('Key accepted, but unavailable now. Rate limited (HTTP 429)');
    expect(reason.getAttribute('title')).toBe(
      'Key accepted, but unavailable now. Rate limited (HTTP 429)'
    );
  });

  it('renders rate limited static copy without a server reason and shows HTTP when not in reason', () => {
    render(
      <ConnectionKeyCheckResult
        check={makeCheck({
          status: 'rate_limited',
          httpStatus: 402,
          reason: undefined,
        })}
      />
    );

    expect(screen.getByText('HTTP 402')).toBeTruthy();
    expect(screen.getByText('Key accepted, but unavailable now.')).toBeTruthy();
  });

  it('renders could not verify with neutral strong border tokens', () => {
    render(
      <ConnectionKeyCheckResult
        check={makeCheck({
          status: 'could_not_verify',
          httpStatus: 500,
          reason: undefined,
        })}
      />
    );

    const badge = screen.getByText('Could not verify');
    expect(badge.className).toContain('border-chatroom-border-strong');
    expect(badge.className).toContain('text-chatroom-text-secondary');
    expect(screen.getByText('HTTP 500')).toBeTruthy();
    expect(screen.queryByText(/Key accepted/)).toBeNull();
  });
});
