import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WINDOW_NOTIFICATION_FALLBACK_FAILED_EVENT } from '../utils/notificationBlockedReason';
import { showNotification } from '../utils/showNotification';

const originalNotification = Object.getOwnPropertyDescriptor(window, 'Notification');
const originalServiceWorker = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
const originalAudioContext = Object.getOwnPropertyDescriptor(window, 'AudioContext');

let audioContextCount = 0;

class StubAudioContext {
  state: AudioContextState = 'running';
  currentTime = 0;
  destination = {};
  resume = vi.fn(async () => {});
  close = vi.fn();

  constructor() {
    audioContextCount += 1;
  }

  createOscillator() {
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
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    };
  }
}

interface BrowserStub {
  permission: NotificationPermission;
  requestPermission?: ReturnType<typeof vi.fn>;
  controller?: object | null;
  throwsOnConstruct?: boolean;
}

function stubBrowser(options: BrowserStub) {
  const requestPermission = options.requestPermission ?? vi.fn().mockResolvedValue('default');
  const throwsOnConstruct = options.throwsOnConstruct ?? false;

  class StubNotification {
    static permission: NotificationPermission = options.permission;
    static requestPermission = requestPermission;

    close = vi.fn();
    onclick: (() => void) | null = null;

    constructor() {
      if (throwsOnConstruct) throw new Error('Notification construction blocked');
    }
  }
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    writable: true,
    value: StubNotification,
  });

  const swListeners = new Map<string, Set<() => void>>();
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      controller: options.controller ?? null,
      addEventListener: vi.fn((type: string, listener: () => void) => {
        const set = swListeners.get(type) ?? new Set();
        set.add(listener);
        swListeners.set(type, set);
      }),
      removeEventListener: vi.fn((type: string, listener: () => void) => {
        swListeners.get(type)?.delete(listener);
      }),
    },
  });

  return {
    StubNotification,
    requestPermission,
    emit(type: string) {
      for (const listener of swListeners.get(type) ?? []) listener();
    },
  };
}

async function renderNotice() {
  vi.resetModules();
  const mod = await import('./NotificationBlockedNotice');
  return render(<mod.NotificationBlockedNotice />);
}

afterEach(() => {
  vi.restoreAllMocks();
  audioContextCount = 0;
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

describe('NotificationBlockedNotice', () => {
  it('renders no band and an empty live region when notifications are granted with a controller', async () => {
    stubBrowser({ permission: 'granted', controller: { postMessage: vi.fn() } });

    await renderNotice();

    expect(screen.queryByTestId('notification-blocked-notice')).toBeNull();
    expect(screen.getByTestId('notification-blocked-announcement')).toHaveTextContent('');
  });

  it('renders the permission-denied state with the exact copy and no action', async () => {
    stubBrowser({ permission: 'denied', controller: { postMessage: vi.fn() } });

    await renderNotice();

    expect(screen.getByTestId('notification-blocked-notice')).toHaveAttribute(
      'data-state',
      'permission-denied'
    );
    expect(screen.getByText('Notifications blocked')).toBeInTheDocument();
    expect(
      screen.getByText(
        "Open this site's browser settings, set Notifications to Allow, then reload. Sound alerts still play."
      )
    ).toBeInTheDocument();
    expect(screen.queryByTestId('notification-blocked-action')).toBeNull();
  });

  it('renders the permission-default copy and the Allow notifications action with an uppercase label', async () => {
    stubBrowser({ permission: 'default' });

    await renderNotice();
    await act(async () => {});

    expect(screen.getByText('Notifications not allowed')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Select Allow notifications and accept the browser prompt. Sound alerts still play.'
      )
    ).toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Allow notifications' });
    expect(button).toHaveClass('uppercase');
  });

  it('marks the button busy while a request is in flight and shows the outcome line after a default result', async () => {
    let resolveRequest: (value: NotificationPermission) => void = () => {};
    const pending = new Promise<NotificationPermission>((resolve) => {
      resolveRequest = resolve;
    });
    const requestPermission = vi.fn().mockResolvedValueOnce('default').mockReturnValueOnce(pending);
    stubBrowser({ permission: 'default', requestPermission });

    await renderNotice();
    await act(async () => {});
    expect(screen.queryByTestId('notification-blocked-outcome')).toBeNull();

    fireEvent.click(screen.getByTestId('notification-blocked-action'));

    const button = screen.getByTestId('notification-blocked-action');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveTextContent('Allow notifications');

    await act(async () => {
      resolveRequest('default');
    });

    expect(screen.getByTestId('notification-blocked-outcome')).toHaveTextContent(
      'Permission not granted. Try again.'
    );
    expect(button).not.toHaveAttribute('aria-disabled');
    expect(button).not.toHaveAttribute('aria-busy');
  });

  it('unmounts the band when the request resolves granted', async () => {
    const stub = stubBrowser({ permission: 'default' });
    stub.requestPermission.mockImplementation(async () => {
      stub.StubNotification.permission = 'granted';
      return 'granted';
    });

    await renderNotice();
    await act(async () => {});

    expect(screen.queryByTestId('notification-blocked-notice')).toBeNull();
    expect(screen.getByTestId('notification-blocked-announcement')).toHaveTextContent('');
  });

  it('renders the unsupported state when window.Notification is missing', async () => {
    stubBrowser({ permission: 'default' });
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      writable: true,
      value: undefined,
    });

    await renderNotice();

    expect(screen.getByTestId('notification-blocked-notice')).toHaveAttribute(
      'data-state',
      'unsupported'
    );
    expect(
      screen.getByText(
        'This browser does not support notifications. Open the app in a browser that supports them. Sound alerts still play.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByTestId('notification-blocked-action')).toBeNull();
  });

  it('renders no-delivery-path when the window Notification constructor throws during delivery', async () => {
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      writable: true,
      value: StubAudioContext,
    });
    stubBrowser({ permission: 'granted', controller: null, throwsOnConstruct: true });

    await renderNotice();
    expect(screen.queryByTestId('notification-blocked-notice')).toBeNull();

    expect(() => {
      act(() => {
        showNotification('Room', 'Tasks complete', 'tag-1', 'id');
      });
    }).not.toThrow();

    expect(audioContextCount).toBe(1);
    expect(screen.getByTestId('notification-blocked-notice')).toHaveAttribute(
      'data-state',
      'no-delivery-path'
    );
    expect(
      screen.getByText(
        'Notifications cannot be shown right now. Reload the page to reconnect them. Sound alerts still play.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByTestId('notification-blocked-action')).toBeNull();
  });

  it('has no dismiss control and no dialog or alert role', async () => {
    stubBrowser({ permission: 'denied', controller: { postMessage: vi.fn() } });

    await renderNotice();

    expect(screen.queryByRole('button', { name: /dismiss/i })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not move focus when the band mounts', async () => {
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();
    stubBrowser({ permission: 'denied', controller: { postMessage: vi.fn() } });

    try {
      await renderNotice();

      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
    }
  });

  it('announces the literal label and message for each blocked state', async () => {
    const states: {
      setup: () => void;
      announcement: string;
      flushMountRequest?: boolean;
      dispatchFallbackFailedEvent?: boolean;
    }[] = [
      {
        setup: () => stubBrowser({ permission: 'denied', controller: { postMessage: vi.fn() } }),
        announcement:
          "Notifications blocked. Open this site's browser settings, set Notifications to Allow, then reload. Sound alerts still play.",
      },
      {
        setup: () => stubBrowser({ permission: 'default' }),
        announcement:
          'Notifications not allowed. Select Allow notifications and accept the browser prompt. Sound alerts still play.',
        flushMountRequest: true,
      },
      {
        setup: () => {
          stubBrowser({ permission: 'default' });
          Object.defineProperty(window, 'Notification', {
            configurable: true,
            writable: true,
            value: undefined,
          });
        },
        announcement:
          'Notifications blocked. This browser does not support notifications. Open the app in a browser that supports them. Sound alerts still play.',
      },
      {
        setup: () => stubBrowser({ permission: 'granted', controller: null }),
        announcement:
          'Notifications blocked. Notifications cannot be shown right now. Reload the page to reconnect them. Sound alerts still play.',
        dispatchFallbackFailedEvent: true,
      },
    ];

    for (const state of states) {
      state.setup();
      await renderNotice();
      if (state.flushMountRequest) await act(async () => {});
      if (state.dispatchFallbackFailedEvent) {
        act(() => {
          window.dispatchEvent(new CustomEvent(WINDOW_NOTIFICATION_FALLBACK_FAILED_EVENT));
        });
      }

      expect(screen.getByTestId('notification-blocked-announcement').textContent).toBe(
        state.announcement
      );
      cleanup();
    }
  });

  it('renders no band and an empty live region on the server', async () => {
    stubBrowser({ permission: 'denied', controller: { postMessage: vi.fn() } });
    vi.resetModules();
    const { NotificationBlockedNotice } = await import('./NotificationBlockedNotice');

    const html = renderToString(<NotificationBlockedNotice />);

    expect(html).toContain('notification-blocked-announcement');
    expect(html).not.toContain('notification-blocked-notice');
    expect(html).not.toContain('Notifications');
  });
});
