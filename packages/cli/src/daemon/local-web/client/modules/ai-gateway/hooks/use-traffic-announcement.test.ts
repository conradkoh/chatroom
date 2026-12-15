// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useTrafficAnnouncement } from './use-traffic-announcement';
import type { TrafficEntryView, TrafficSummaryView } from '../schemas';

const zeroSummary: TrafficSummaryView = {
  total: 0,
  firstAttemptSuccess: 0,
  failoverSuccess: 0,
  failed: 0,
};

function summaryWithTotal(total: number): TrafficSummaryView {
  return { ...zeroSummary, total };
}

function makeEntry(id: string, overrides: Partial<TrafficEntryView> = {}): TrafficEntryView {
  return {
    id,
    at: '2026-01-02T03:04:05.000Z',
    model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
    outcome: 'success',
    attempts: [],
    httpStatus: 200,
    latencyMs: 842,
    ...overrides,
  };
}

type Props = {
  visible: boolean;
  summary: TrafficSummaryView;
  recent: TrafficEntryView[];
};

function renderAnnouncement(initialProps: Props) {
  return renderHook((props: Props) => useTrafficAnnouncement(props), { initialProps });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useTrafficAnnouncement', () => {
  it('returns an empty announcement for initial snapshot entries', () => {
    const { result } = renderAnnouncement({
      visible: true,
      summary: summaryWithTotal(1),
      recent: [makeEntry('e1')],
    });
    expect(result.current).toBe('');

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(result.current).toBe('');
  });

  it('announces one new entry after the coalescing window', () => {
    const { result, rerender } = renderAnnouncement({
      visible: true,
      summary: zeroSummary,
      recent: [],
    });

    rerender({
      visible: true,
      summary: summaryWithTotal(1),
      recent: [makeEntry('e1', { outcome: 'failover_success' })],
    });
    expect(result.current).toBe('');

    act(() => {
      vi.advanceTimersByTime(1499);
    });
    expect(result.current).toBe('');

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe(
      'New gateway request: Failover success for chatroom-local-ai-gateway/deepseek-v4.1-flash. Total requests 1.'
    );
  });

  it('coalesces multiple entries in one window into one announcement', () => {
    const { result, rerender } = renderAnnouncement({
      visible: true,
      summary: zeroSummary,
      recent: [],
    });

    rerender({
      visible: true,
      summary: summaryWithTotal(1),
      recent: [makeEntry('e1')],
    });
    rerender({
      visible: true,
      summary: summaryWithTotal(2),
      recent: [makeEntry('e2', { outcome: 'all_failed' }), makeEntry('e1')],
    });

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(result.current).toBe(
      '2 new gateway requests. Latest: Failed for chatroom-local-ai-gateway/deepseek-v4.1-flash. Total requests 2.'
    );
  });

  it('returns empty while hidden and does not announce old entries when visible again', () => {
    const { result, rerender } = renderAnnouncement({
      visible: false,
      summary: summaryWithTotal(1),
      recent: [makeEntry('e1')],
    });
    expect(result.current).toBe('');

    rerender({
      visible: true,
      summary: summaryWithTotal(1),
      recent: [makeEntry('e1')],
    });
    expect(result.current).toBe('');

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(result.current).toBe('');

    rerender({
      visible: true,
      summary: summaryWithTotal(2),
      recent: [makeEntry('e2'), makeEntry('e1')],
    });
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(result.current).toBe(
      'New gateway request: Success for chatroom-local-ai-gateway/deepseek-v4.1-flash. Total requests 2.'
    );
  });

  it('cancels a pending announcement when traffic becomes hidden', () => {
    const { result, rerender } = renderAnnouncement({
      visible: true,
      summary: zeroSummary,
      recent: [],
    });

    rerender({
      visible: true,
      summary: summaryWithTotal(1),
      recent: [makeEntry('e1')],
    });
    rerender({
      visible: false,
      summary: summaryWithTotal(1),
      recent: [makeEntry('e1')],
    });
    expect(result.current).toBe('');

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(result.current).toBe('');

    rerender({
      visible: true,
      summary: summaryWithTotal(1),
      recent: [makeEntry('e1')],
    });
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(result.current).toBe('');
  });
});
