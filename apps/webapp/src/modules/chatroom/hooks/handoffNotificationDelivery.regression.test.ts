/**
 * Regression evidence for the reported defects:
 *  1. Notification sound never plays when the browser holds the AudioContext
 *     suspended (autoplay policy / background tab).
 *  2. One handoff in the open, hidden chatroom fires both notification paths
 *     and plays the sound twice.
 *  3. A second handoff in a chatroom whose previous handoff is still unread
 *     produces no notification (transition-only detection).
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useGlobalHandoffNotification } from './useGlobalHandoffNotification';
import { useHandoffNotification } from './useHandoffNotification';
import type { HandoffNotificationTarget } from '../context/ChatroomListingContext';
import { playNotificationSound } from '../utils/playNotificationSound';

// ─── AudioContext spy ────────────────────────────────────────────────────────

let oscillatorStarts = 0;
let lastResumeSpy: ReturnType<typeof vi.fn>;

class SuspendedAudioContext {
  state: AudioContextState = 'suspended';
  currentTime = 0;
  destination = {};
  resume = vi.fn(async () => {
    this.state = 'running';
  });
  close = vi.fn();

  constructor() {
    lastResumeSpy = this.resume;
  }

  createOscillator() {
    return {
      type: 'sine',
      frequency: { value: 0 },
      connect: vi.fn(),
      start: vi.fn(() => {
        oscillatorStarts += 1;
      }),
      stop: vi.fn(),
      onended: null as (() => void) | null,
    };
  }

  createGain() {
    return {
      gain: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    };
  }
}

// ─── Notification / Service Worker mocks ─────────────────────────────────────

class MockNotification {
  static permission: NotificationPermission = 'granted';
  static requestPermission = vi.fn().mockResolvedValue('granted' as const);
}

const swPostMessage = vi.fn();

function enableServiceWorker() {
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      controller: { postMessage: swPostMessage },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      register: vi.fn().mockResolvedValue({}),
    },
  });
}

function setDocumentHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => hidden,
  });
}

beforeEach(() => {
  oscillatorStarts = 0;
  lastResumeSpy = vi.fn();
  swPostMessage.mockClear();
  MockNotification.permission = 'granted';
  MockNotification.requestPermission.mockClear();

  localStorage.setItem(
    'chatroom:notification-sound-settings',
    JSON.stringify({ muted: false, profile: 'standard', volume: 0.75 })
  );

  enableServiceWorker();
  Object.defineProperty(window, 'AudioContext', {
    configurable: true,
    writable: true,
    value: SuspendedAudioContext,
  });
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    value: MockNotification,
  });
  setDocumentHidden(false);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('handoff notification delivery regressions', () => {
  it('resumes a suspended AudioContext before scheduling the sound', () => {
    playNotificationSound();

    // The oscillator is scheduled, but a suspended context produces no audio
    // until the context is resumed.
    expect(lastResumeSpy).toHaveBeenCalledTimes(1);
  });

  it('fires one notification and one sound for a handoff in the open, hidden chatroom', () => {
    vi.useFakeTimers();
    setDocumentHidden(true);

    const initialMessages = [
      { _id: 'm0', type: 'message', senderRole: 'planner', targetRole: 'user' },
    ];
    const initialTargets = [{ _id: 'room-1', name: 'Room', hasUnreadHandoff: false }];

    const { rerender } = renderHook(
      ({
        messages,
        targets,
      }: {
        messages: typeof initialMessages;
        targets: typeof initialTargets;
      }) => {
        useHandoffNotification(messages, 'room-1', { name: 'Room' });
        useGlobalHandoffNotification(targets);
      },
      { initialProps: { messages: initialMessages, targets: initialTargets } }
    );

    expect(swPostMessage).not.toHaveBeenCalled();

    rerender({
      messages: [
        ...initialMessages,
        { _id: 'handoff-1', type: 'handoff', senderRole: 'builder', targetRole: 'user' },
      ],
      targets: [{ _id: 'room-1', name: 'Room', hasUnreadHandoff: true }],
    });

    expect(swPostMessage).toHaveBeenCalledTimes(1);
    expect(oscillatorStarts).toBe(1);
  });

  it('notifies again when a second handoff completes while the previous handoff is still unread', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const pageStartedAt = Date.now();

    const initialTargets: HandoffNotificationTarget[] = [
      { _id: 'room-1', name: 'Room', hasUnreadHandoff: false },
    ];
    const { rerender } = renderHook(
      ({ targets }: { targets: HandoffNotificationTarget[] }) =>
        useGlobalHandoffNotification(targets),
      { initialProps: { targets: initialTargets } }
    );

    // First handoff completes: the marker advances past page start.
    rerender({
      targets: [
        { _id: 'room-1', name: 'Room', hasUnreadHandoff: true, handoffEventAt: pageStartedAt + 1 },
      ],
    });
    expect(swPostMessage).toHaveBeenCalledTimes(1);

    // Second handoff completes in the same room while the first stays unread.
    // The backend leaves hasUnreadHandoff true and advances handoffEventAt.
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    rerender({
      targets: [
        {
          _id: 'room-1',
          name: 'Room',
          hasUnreadHandoff: true,
          handoffEventAt: pageStartedAt + 4001,
        },
      ],
    });

    expect(swPostMessage).toHaveBeenCalledTimes(2);
    expect(oscillatorStarts).toBe(2);
  });
});
