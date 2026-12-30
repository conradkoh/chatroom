import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useHandoffNotification } from './useHandoffNotification';

function makeMessage(
  overrides: Partial<{
    _id: string;
    type: string;
    senderRole: string;
    targetRole: string;
  }> = {}
) {
  return {
    _id: overrides._id ?? 'm-1',
    type: overrides.type ?? 'handoff',
    senderRole: overrides.senderRole ?? 'planner',
    targetRole: overrides.targetRole ?? 'user',
  };
}

const swPostMessage = vi.fn();
const notificationCalls: unknown[] = [];
let oscillatorStarts = 0;

class MockNotification {
  static permission: NotificationPermission = 'granted';
  static requestPermission = vi.fn().mockResolvedValue('granted' as const);

  close = vi.fn();
  onclick: (() => void) | null = null;

  constructor(title: string, options?: NotificationOptions) {
    notificationCalls.push({ title, options });
  }
}

class MockAudioContext {
  state: AudioContextState = 'running';
  currentTime = 0;
  destination = {};
  resume = vi.fn(async () => {});
  close = vi.fn();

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

const originalHidden = Object.getOwnPropertyDescriptor(document, 'hidden');
const originalNotification = Object.getOwnPropertyDescriptor(window, 'Notification');
const originalServiceWorker = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
const originalAudioContext = Object.getOwnPropertyDescriptor(window, 'AudioContext');

function setDocumentHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => hidden,
  });
}

beforeEach(() => {
  swPostMessage.mockClear();
  notificationCalls.length = 0;
  oscillatorStarts = 0;
  MockNotification.permission = 'granted';
  MockNotification.requestPermission.mockClear();

  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      controller: { postMessage: swPostMessage },
      register: vi.fn().mockResolvedValue({}),
    },
  });
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    writable: true,
    value: MockNotification,
  });
  Object.defineProperty(window, 'AudioContext', {
    configurable: true,
    writable: true,
    value: MockAudioContext,
  });
  localStorage.setItem(
    'chatroom:notification-sound-settings',
    JSON.stringify({ muted: false, profile: 'standard', volume: 0.75 })
  );
});

afterEach(() => {
  localStorage.clear();
  if (originalHidden) Object.defineProperty(document, 'hidden', originalHidden);
  if (originalNotification) {
    Object.defineProperty(window, 'Notification', originalNotification);
  } else {
    delete (window as { Notification?: unknown }).Notification;
  }
  if (originalServiceWorker) {
    Object.defineProperty(navigator, 'serviceWorker', originalServiceWorker);
  } else {
    delete (navigator as { serviceWorker?: unknown }).serviceWorker;
  }
  if (originalAudioContext) {
    Object.defineProperty(window, 'AudioContext', originalAudioContext);
  } else {
    delete (window as { AudioContext?: unknown }).AudioContext;
  }
});

describe('useHandoffNotification (de-scoped)', () => {
  it('delivers no notification or sound for a handoff on a hidden tab', () => {
    setDocumentHidden(true);
    const initialMessages = [makeMessage({ _id: 'init-1', type: 'message' })];
    const { rerender } = renderHook(({ msgs }) => useHandoffNotification(msgs, 'room-1'), {
      initialProps: { msgs: initialMessages },
    });

    rerender({ msgs: [...initialMessages, makeMessage({ _id: 'handoff-1' })] });

    expect(swPostMessage).not.toHaveBeenCalled();
    expect(notificationCalls).toHaveLength(0);
    expect(oscillatorStarts).toBe(0);
  });

  it('does not notify when document is visible: the global listener owns visible-tab delivery', () => {
    setDocumentHidden(false);
    const initialMessages = [makeMessage({ _id: 'init-1', type: 'message' })];
    const { rerender } = renderHook(({ msgs }) => useHandoffNotification(msgs, 'room-1'), {
      initialProps: { msgs: initialMessages },
    });

    rerender({ msgs: [...initialMessages, makeMessage({ _id: 'handoff-1' })] });

    expect(swPostMessage).not.toHaveBeenCalled();
    expect(notificationCalls).toHaveLength(0);
    expect(oscillatorStarts).toBe(0);
  });

  it('does not request notification permission on mount', () => {
    MockNotification.permission = 'default';

    renderHook(() => useHandoffNotification([], 'room-1'));

    expect(MockNotification.requestPermission).not.toHaveBeenCalled();
  });
});
