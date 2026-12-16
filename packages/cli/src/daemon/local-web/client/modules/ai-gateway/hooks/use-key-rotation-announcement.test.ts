// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useKeyRotationAnnouncement } from './use-key-rotation-announcement';
import type { KeyRotationEventView, KeyRotationView } from '../schemas';

function makeEvent(
  id: string,
  overrides: Partial<KeyRotationEventView> = {}
): KeyRotationEventView {
  return {
    id,
    at: '2026-01-02T03:04:05.000Z',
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

function view(...recent: KeyRotationEventView[]): KeyRotationView {
  return { total: recent.length, recent };
}

type Props = {
  visible: boolean;
  keyRotations: KeyRotationView | undefined;
};

function renderAnnouncement(initialProps: Props) {
  return renderHook((props: Props) => useKeyRotationAnnouncement(props), { initialProps });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useKeyRotationAnnouncement', () => {
  it('returns an empty announcement for initial snapshot entries', () => {
    const { result } = renderAnnouncement({
      visible: true,
      keyRotations: view(makeEvent('r1')),
    });
    expect(result.current).toBe('');

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(result.current).toBe('');
  });

  it('announces one new event after the coalescing window with a retry target', () => {
    const { result, rerender } = renderAnnouncement({
      visible: true,
      keyRotations: view(),
    });

    rerender({ visible: true, keyRotations: view(makeEvent('r1')) });
    expect(result.current).toBe('');

    act(() => {
      vi.advanceTimersByTime(1499);
    });
    expect(result.current).toBe('');

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe(
      'Key rotation: Personal account moved to the bottom for chatroom-local-ai-gateway/deepseek-v4.1-flash. Retried on Work account: Succeeded.'
    );
  });

  it('announces a new event without a retry target as no next connection', () => {
    const { result, rerender } = renderAnnouncement({
      visible: true,
      keyRotations: view(),
    });

    rerender({
      visible: true,
      keyRotations: view(
        makeEvent('r1', {
          retryTargetConnectionId: undefined,
          retryTargetLabel: undefined,
          outcome: 'no_next',
        })
      ),
    });

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(result.current).toBe(
      'Key rotation: Personal account moved to the bottom for chatroom-local-ai-gateway/deepseek-v4.1-flash. No next connection.'
    );
  });

  it('coalesces multiple events in one window using the newest event', () => {
    const { result, rerender } = renderAnnouncement({
      visible: true,
      keyRotations: view(),
    });

    rerender({
      visible: true,
      keyRotations: view(makeEvent('r1', { outcome: 'failure', retryTargetLabel: 'Work account' })),
    });
    rerender({
      visible: true,
      keyRotations: view(
        makeEvent('r2', {
          connectionLabel: 'Work account',
          failureKind: 'quota',
          retryTargetConnectionId: undefined,
          retryTargetLabel: undefined,
          outcome: 'no_next',
        }),
        makeEvent('r1', { outcome: 'failure', retryTargetLabel: 'Work account' })
      ),
    });

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(result.current).toBe(
      '2 key rotations. Latest: Work account moved to the bottom for chatroom-local-ai-gateway/deepseek-v4.1-flash. No next connection.'
    );
  });

  it('returns empty while hidden, ignores old events on re-enable, and then announces new ones', () => {
    const { result, rerender } = renderAnnouncement({
      visible: false,
      keyRotations: view(makeEvent('r1')),
    });
    expect(result.current).toBe('');

    rerender({
      visible: true,
      keyRotations: view(makeEvent('r1')),
    });
    expect(result.current).toBe('');

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(result.current).toBe('');

    rerender({
      visible: true,
      keyRotations: view(makeEvent('r2'), makeEvent('r1')),
    });
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(result.current).toBe(
      'Key rotation: Personal account moved to the bottom for chatroom-local-ai-gateway/deepseek-v4.1-flash. Retried on Work account: Succeeded.'
    );
  });

  it('cancels a pending announcement when hidden', () => {
    const { result, rerender } = renderAnnouncement({
      visible: true,
      keyRotations: view(),
    });

    rerender({ visible: true, keyRotations: view(makeEvent('r1')) });
    rerender({ visible: false, keyRotations: view(makeEvent('r1')) });
    expect(result.current).toBe('');

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(result.current).toBe('');

    rerender({ visible: true, keyRotations: view(makeEvent('r1')) });
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(result.current).toBe('');
  });

  it('clears the timer on unmount', () => {
    const { rerender, unmount } = renderAnnouncement({
      visible: true,
      keyRotations: view(),
    });
    rerender({ visible: true, keyRotations: view(makeEvent('r1')) });
    unmount();

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(vi.getTimerCount()).toBe(0);
  });
});
