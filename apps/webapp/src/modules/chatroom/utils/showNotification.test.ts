import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WINDOW_NOTIFICATION_FALLBACK_FAILED_EVENT } from './notificationBlockedReason';
import { showNotification } from './showNotification';

const STORAGE_KEY = 'chatroom:notification-sound-settings';

let oscillatorCount = 0;
// The shared audio module keeps the last played time across tests in this file.
let testNow = new Date('2027-01-01T00:00:00.000Z').getTime();

class StubAudioContext {
  state: AudioContextState = 'running';
  currentTime = 0;
  destination = {};
  resume = vi.fn(async () => {});
  close = vi.fn();

  createOscillator() {
    oscillatorCount += 1;
    return {
      type: 'sine',
      frequency: { value: 0 },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      onended: null as (() => void) | null,
    };
  }

  createGain() {
    return {
      gain: {
        value: 1,
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
        setTargetAtTime: vi.fn(),
      },
      connect: vi.fn(),
    };
  }
}

interface NotificationCall {
  title: string;
  options?: NotificationOptions;
  close: ReturnType<typeof vi.fn>;
  onclick: (() => void) | null;
}

let notificationCalls: NotificationCall[] = [];
let notificationThrow = false;

function stubNotification(permission: NotificationPermission) {
  class StubNotification {
    static permission: NotificationPermission = permission;
    static requestPermission = vi.fn().mockResolvedValue(permission);

    close = vi.fn();
    onclick: (() => void) | null = null;

    constructor(title: string, options?: NotificationOptions) {
      if (notificationThrow) throw new Error('Notification construction blocked');
      notificationCalls.push({ title, options, close: this.close, onclick: this.onclick });
    }
  }
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    writable: true,
    value: StubNotification,
  });
  return StubNotification;
}

const swPostMessage = vi.fn();

function stubServiceWorker(controller: { postMessage: ReturnType<typeof vi.fn> } | null) {
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      controller,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      register: vi.fn().mockResolvedValue({}),
    },
  });
}

let originalNotification: PropertyDescriptor | undefined;
let originalServiceWorker: PropertyDescriptor | undefined;
let originalAudioContext: PropertyDescriptor | undefined;

beforeEach(() => {
  oscillatorCount = 0;
  testNow += 60_000;
  vi.useFakeTimers();
  vi.setSystemTime(testNow);
  notificationCalls = [];
  notificationThrow = false;
  swPostMessage.mockClear();

  originalNotification = Object.getOwnPropertyDescriptor(window, 'Notification');
  originalServiceWorker = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
  originalAudioContext = Object.getOwnPropertyDescriptor(window, 'AudioContext');

  // The single-note profile keeps one oscillator start per played sound.
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ muted: false, profile: 'subtle', volume: 0.75 })
  );
  Object.defineProperty(window, 'AudioContext', {
    configurable: true,
    writable: true,
    value: StubAudioContext,
  });
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();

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

describe('showNotification', () => {
  it('posts nothing and creates no window Notification when permission is denied', () => {
    stubNotification('denied');
    stubServiceWorker({ postMessage: swPostMessage });

    expect(() =>
      showNotification('Room', 'Tasks complete', 'chatroom-handoff-1', 'room-1')
    ).not.toThrow();

    expect(swPostMessage).not.toHaveBeenCalled();
    expect(notificationCalls).toHaveLength(0);
    expect(oscillatorCount).toBe(1);
  });

  it('posts SHOW_NOTIFICATION to the service worker when permission is granted and a controller exists', () => {
    stubNotification('granted');
    stubServiceWorker({ postMessage: swPostMessage });

    showNotification('Room', 'Tasks complete', 'chatroom-handoff-1', 'room-1');

    expect(swPostMessage).toHaveBeenCalledTimes(1);
    expect(swPostMessage).toHaveBeenCalledWith({
      type: 'SHOW_NOTIFICATION',
      payload: {
        title: 'Room',
        body: 'Tasks complete',
        tag: 'chatroom-handoff-1',
        chatroomId: 'room-1',
      },
    });
    expect(notificationCalls).toHaveLength(0);
  });

  it('falls back to window Notification and closes it after 5000 ms when no controller exists', () => {
    stubNotification('granted');
    stubServiceWorker(null);

    showNotification('Room', 'Tasks complete', 'chatroom-handoff-1', 'room-1');

    expect(notificationCalls).toHaveLength(1);
    expect(notificationCalls[0]?.title).toBe('Room');
    expect(notificationCalls[0]?.options).toEqual({
      body: 'Tasks complete',
      tag: 'chatroom-handoff-1',
    });
    expect(notificationCalls[0]?.close).not.toHaveBeenCalled();

    vi.advanceTimersByTime(5000);
    expect(notificationCalls[0]?.close).toHaveBeenCalledTimes(1);
  });

  it('dispatches the fallback-failed event and plays the sound when window Notification throws', () => {
    stubNotification('granted');
    stubServiceWorker(null);
    notificationThrow = true;
    const listener = vi.fn();
    window.addEventListener(WINDOW_NOTIFICATION_FALLBACK_FAILED_EVENT, listener);

    try {
      expect(() =>
        showNotification('Room', 'Tasks complete', 'chatroom-handoff-1', 'room-1')
      ).not.toThrow();

      expect(listener).toHaveBeenCalledTimes(1);
      expect(oscillatorCount).toBe(1);
    } finally {
      window.removeEventListener(WINDOW_NOTIFICATION_FALLBACK_FAILED_EVENT, listener);
    }
  });

  it('posts nothing and creates no window Notification when permission is default', () => {
    stubNotification('default');
    stubServiceWorker({ postMessage: swPostMessage });

    showNotification('Room', 'Tasks complete', 'chatroom-handoff-1', 'room-1');

    expect(swPostMessage).not.toHaveBeenCalled();
    expect(notificationCalls).toHaveLength(0);
    expect(oscillatorCount).toBe(1);
  });

  it('delivers both notifications and plays one sound inside the minimum gap', () => {
    stubNotification('granted');
    stubServiceWorker({ postMessage: swPostMessage });

    showNotification('Room', 'First', 'chatroom-handoff-1', 'room-1');
    showNotification('Room', 'Second', 'chatroom-handoff-2', 'room-2');

    expect(swPostMessage).toHaveBeenCalledTimes(2);
    expect(oscillatorCount).toBe(1);
  });
});
