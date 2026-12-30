import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WINDOW_NOTIFICATION_FALLBACK_FAILED_EVENT } from '../utils/notificationBlockedReason';

const originalNotification = Object.getOwnPropertyDescriptor(window, 'Notification');
const originalServiceWorker = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');

function stubNotification(
  permission: NotificationPermission,
  requestPermission: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue(permission)
) {
  class StubNotification {
    static permission: NotificationPermission = permission;
    static requestPermission = requestPermission;
  }
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    writable: true,
    value: StubNotification,
  });
  return { StubNotification, requestPermission };
}

function stubServiceWorker(controller: object | null) {
  const listeners = new Map<string, Set<() => void>>();
  const serviceWorker = {
    controller,
    addEventListener: vi.fn((type: string, listener: () => void) => {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    }),
    removeEventListener: vi.fn((type: string, listener: () => void) => {
      listeners.get(type)?.delete(listener);
    }),
  };
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: serviceWorker,
  });
  return {
    serviceWorker,
    emit(type: string) {
      for (const listener of listeners.get(type) ?? []) listener();
    },
  };
}

async function loadHook() {
  vi.resetModules();
  const mod = await import('./useNotificationBlockedReason');
  return mod.useNotificationBlockedReason;
}

afterEach(() => {
  vi.restoreAllMocks();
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
});

describe('useNotificationBlockedReason', () => {
  it('returns the resting state when notifications are granted and a controller exists', async () => {
    const { requestPermission } = stubNotification('granted');
    stubServiceWorker({ postMessage: vi.fn() });
    const useNotificationBlockedReason = await loadHook();

    const { result } = renderHook(() => useNotificationBlockedReason());

    expect(result.current).toEqual({
      reason: null,
      isRequesting: false,
      outcome: 'none',
      requestPermission: expect.any(Function),
    });
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it('requests permission exactly once on mount when permission is default', async () => {
    const { requestPermission } = stubNotification('default', vi.fn().mockResolvedValue('default'));
    stubServiceWorker({ postMessage: vi.fn() });
    const useNotificationBlockedReason = await loadHook();

    const { result } = renderHook(() => useNotificationBlockedReason());
    await act(async () => {});

    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(result.current.reason).toBe('permission-default');
    expect(result.current.outcome).toBe('none');
  });

  it('requests permission once on the first pointerdown and not again on keydown', async () => {
    const { requestPermission } = stubNotification('default', vi.fn().mockResolvedValue('default'));
    stubServiceWorker({ postMessage: vi.fn() });
    const useNotificationBlockedReason = await loadHook();

    renderHook(() => useNotificationBlockedReason());
    await act(async () => {});
    expect(requestPermission).toHaveBeenCalledTimes(1);

    act(() => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(requestPermission).toHaveBeenCalledTimes(2);

    act(() => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }));
    });
    expect(requestPermission).toHaveBeenCalledTimes(2);
  });

  it('sends one request when the first gesture is a click on the Allow notifications button', async () => {
    const pending = new Promise<NotificationPermission>(() => {});
    const requestPermission = vi.fn().mockResolvedValueOnce('default').mockReturnValueOnce(pending);
    stubNotification('default', requestPermission);
    stubServiceWorker({ postMessage: vi.fn() });
    const useNotificationBlockedReason = await loadHook();

    const { result } = renderHook(() => useNotificationBlockedReason());
    await act(async () => {});
    expect(requestPermission).toHaveBeenCalledTimes(1);

    const button = document.createElement('button');
    document.body.appendChild(button);
    act(() => {
      button.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      result.current.requestPermission();
    });
    expect(requestPermission).toHaveBeenCalledTimes(2);
    button.remove();
  });

  it('clears the reason to null when a request resolves granted', async () => {
    const { StubNotification, requestPermission } = stubNotification(
      'default',
      vi.fn().mockResolvedValueOnce('default')
    );
    stubServiceWorker({ postMessage: vi.fn() });
    const useNotificationBlockedReason = await loadHook();

    const { result } = renderHook(() => useNotificationBlockedReason());
    await act(async () => {});
    expect(result.current.reason).toBe('permission-default');

    StubNotification.permission = 'granted';
    requestPermission.mockImplementationOnce(async () => 'granted');
    await act(async () => {
      result.current.requestPermission();
    });

    expect(result.current.reason).toBeNull();
    expect(result.current.outcome).toBe('granted');
  });

  it('sets outcome default and keeps the reason when a request resolves default', async () => {
    const { requestPermission } = stubNotification(
      'default',
      vi.fn().mockResolvedValueOnce('default')
    );
    stubServiceWorker({ postMessage: vi.fn() });
    const useNotificationBlockedReason = await loadHook();

    const { result } = renderHook(() => useNotificationBlockedReason());
    await act(async () => {});
    expect(result.current.outcome).toBe('none');

    requestPermission.mockResolvedValueOnce('default');
    await act(async () => {
      result.current.requestPermission();
    });

    expect(result.current.reason).toBe('permission-default');
    expect(result.current.outcome).toBe('default');
    expect(result.current.isRequesting).toBe(false);
  });

  it('sets reason permission-denied and outcome denied when a request resolves denied', async () => {
    const { StubNotification, requestPermission } = stubNotification(
      'default',
      vi.fn().mockResolvedValueOnce('default')
    );
    stubServiceWorker({ postMessage: vi.fn() });
    const useNotificationBlockedReason = await loadHook();

    const { result } = renderHook(() => useNotificationBlockedReason());
    await act(async () => {});

    requestPermission.mockImplementationOnce(async () => {
      StubNotification.permission = 'denied';
      return 'denied';
    });
    await act(async () => {
      result.current.requestPermission();
    });

    expect(result.current.reason).toBe('permission-denied');
    expect(result.current.outcome).toBe('denied');
  });

  it('sets outcome default and clears isRequesting when a request rejects', async () => {
    const { requestPermission } = stubNotification(
      'default',
      vi.fn().mockResolvedValueOnce('default')
    );
    stubServiceWorker({ postMessage: vi.fn() });
    const useNotificationBlockedReason = await loadHook();

    const { result } = renderHook(() => useNotificationBlockedReason());
    await act(async () => {});

    requestPermission.mockRejectedValueOnce(new Error('permission prompt blocked'));
    await act(async () => {
      result.current.requestPermission();
    });
    await Promise.resolve();

    expect(result.current.outcome).toBe('default');
    expect(result.current.isRequesting).toBe(false);
    expect(result.current.reason).toBe('permission-default');
  });

  it('clears no-delivery-path when a service worker controller appears', async () => {
    stubNotification('granted');
    const sw = stubServiceWorker(null);
    const useNotificationBlockedReason = await loadHook();

    const { result } = renderHook(() => useNotificationBlockedReason());
    expect(result.current.reason).toBeNull();

    act(() => {
      window.dispatchEvent(new CustomEvent(WINDOW_NOTIFICATION_FALLBACK_FAILED_EVENT));
    });
    expect(result.current.reason).toBe('no-delivery-path');

    sw.serviceWorker.controller = { postMessage: vi.fn() };
    act(() => {
      sw.emit('controllerchange');
    });
    expect(result.current.reason).toBeNull();
  });

  it('clears the reason on window focus after permission becomes granted', async () => {
    const { StubNotification } = stubNotification('denied');
    stubServiceWorker({ postMessage: vi.fn() });
    const useNotificationBlockedReason = await loadHook();

    const { result } = renderHook(() => useNotificationBlockedReason());
    expect(result.current.reason).toBe('permission-denied');

    StubNotification.permission = 'granted';
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });

    expect(result.current.reason).toBeNull();
  });

  it('sets no-delivery-path when the window fallback fails with no controller', async () => {
    stubNotification('granted');
    stubServiceWorker(null);
    const useNotificationBlockedReason = await loadHook();

    const { result } = renderHook(() => useNotificationBlockedReason());

    act(() => {
      window.dispatchEvent(new CustomEvent(WINDOW_NOTIFICATION_FALLBACK_FAILED_EVENT));
    });

    expect(result.current.reason).toBe('no-delivery-path');
  });

  it('never calls requestPermission when permission is granted and a controller exists', async () => {
    const { requestPermission } = stubNotification('granted');
    stubServiceWorker({ postMessage: vi.fn() });
    const useNotificationBlockedReason = await loadHook();

    renderHook(() => useNotificationBlockedReason());

    expect(requestPermission).not.toHaveBeenCalled();
  });

  it('does not show the earlier outcome when the notice remounts', async () => {
    stubNotification('default', vi.fn().mockResolvedValue('default'));
    stubServiceWorker({ postMessage: vi.fn() });
    const useNotificationBlockedReason = await loadHook();

    const first = renderHook(() => useNotificationBlockedReason());
    await act(async () => {});
    await act(async () => {
      first.result.current.requestPermission();
    });
    expect(first.result.current).toEqual({
      reason: 'permission-default',
      isRequesting: false,
      outcome: 'default',
      requestPermission: expect.any(Function),
    });

    first.unmount();

    const second = renderHook(() => useNotificationBlockedReason());
    expect(second.result.current.outcome).toBe('none');

    await act(async () => {});
    expect(second.result.current).toEqual({
      reason: 'permission-default',
      isRequesting: false,
      outcome: 'none',
      requestPermission: expect.any(Function),
    });
  });

  it('stops requesting permission on a gesture after unmount', async () => {
    const { requestPermission } = stubNotification('default', vi.fn().mockResolvedValue('default'));
    stubServiceWorker({ postMessage: vi.fn() });
    const useNotificationBlockedReason = await loadHook();

    const { unmount } = renderHook(() => useNotificationBlockedReason());
    await act(async () => {});
    expect(requestPermission).toHaveBeenCalledTimes(1);

    unmount();
    act(() => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });

    expect(requestPermission).toHaveBeenCalledTimes(1);
  });
});
