// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './App';

vi.mock('@/modules/logs/LogsPage', () => ({
  LogsPage: () => <div>Logs Page Placeholder</div>,
}));
vi.mock('@/modules/event-stream/EventStreamPage', () => ({
  EventStreamPage: () => <div>Event Stream Page Placeholder</div>,
}));
vi.mock('@/modules/ai-gateway', async () => {
  const { useEffect, useRef } = await import('react');
  return {
    AIGatewayPage: ({
      focusHeadingRequest = false,
      onFocusHeadingRequestHandled,
    }: {
      focusHeadingRequest?: boolean;
      onFocusHeadingRequestHandled?: () => void;
    }) => {
      const headingRef = useRef<HTMLHeadingElement>(null);
      useEffect(() => {
        if (!focusHeadingRequest) return;
        const timer = window.setTimeout(() => {
          headingRef.current?.focus();
          onFocusHeadingRequestHandled?.();
        }, 0);
        return () => window.clearTimeout(timer);
      }, [focusHeadingRequest, onFocusHeadingRequestHandled]);
      return (
        <div>
          <h2 id="ai-gateway-heading" ref={headingRef} tabIndex={-1}>
            AI Gateway
          </h2>
          AI Gateway Page Placeholder
        </div>
      );
    },
  };
});
vi.mock('@/hooks/use-daemon-health', () => ({
  useDaemonHealth: () => ({
    isLoading: false,
    isError: false,
    data: { port: 41234, service: 'v2-local-web' },
  }),
}));

const originalPlatform = window.navigator.platform;

function setUrl(url: string) {
  window.history.replaceState(null, '', url);
}

function setPlatform(platform: string) {
  Object.defineProperty(window.navigator, 'platform', { configurable: true, value: platform });
}

function dispatchKeydown(init: KeyboardEventInit, target: EventTarget = window) {
  const event = new KeyboardEvent('keydown', {
    key: 'p',
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

beforeEach(() => {
  setUrl('/');
});

afterEach(() => {
  cleanup();
  setPlatform(originalPlatform);
  vi.restoreAllMocks();
});

describe('App shell navigation', () => {
  it('renders Logs at / with empty search and marks the Logs link current', () => {
    render(<App />);
    expect(screen.getByText('Logs Page Placeholder')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Logs' }).getAttribute('aria-current')).toBe('page');
    expect(
      screen.getByRole('link', { name: 'Event Stream' }).getAttribute('aria-current')
    ).toBeNull();
  });

  it('renders the app from legacy and new tab params', () => {
    setUrl('/?tab=event-stream');
    const { unmount } = render(<App />);
    expect(screen.getByText('Event Stream Page Placeholder')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Event Stream' }).getAttribute('aria-current')).toBe(
      'page'
    );
    unmount();

    setUrl('/?tab=logs');
    const logs = render(<App />);
    expect(screen.getByText('Logs Page Placeholder')).toBeTruthy();
    logs.unmount();

    setUrl('/?tab=ai-gateway');
    const gateway = render(<App />);
    expect(screen.getByText('AI Gateway Page Placeholder')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'AI Gateway' }).getAttribute('aria-current')).toBe(
      'page'
    );
    gateway.unmount();

    setUrl('/?tab=unknown');
    render(<App />);
    expect(screen.getByText('Logs Page Placeholder')).toBeTruthy();
  });

  it('renders three Apps links in order with hrefs and active classes', () => {
    render(<App />);
    const nav = screen.getByRole('navigation', { name: 'Apps' });
    const links = Array.from(nav.querySelectorAll('a'));
    expect(links.map((link) => link.textContent)).toEqual(['Logs', 'Event Stream', 'AI Gateway']);
    expect(links[0]?.getAttribute('href')).toContain('tab=logs');
    expect(links[1]?.getAttribute('href')).toContain('tab=event-stream');
    expect(links[2]?.getAttribute('href')).toContain('tab=ai-gateway');
    expect(links[0]?.className).toContain('bg-chatroom-bg-secondary');
    expect(links[0]?.className).toContain('text-chatroom-text-primary');
    expect(links[1]?.className).toContain('text-chatroom-text-muted');
  });

  it('pushes history on inactive link click and skips push for the active link', () => {
    setUrl('/?role=builder&chatroomId=room-a');
    const pushSpy = vi.spyOn(window.history, 'pushState');
    render(<App />);

    fireEvent.click(screen.getByRole('link', { name: 'AI Gateway' }));
    expect(pushSpy).toHaveBeenCalledTimes(1);
    const pushedUrl = pushSpy.mock.calls[0]?.[2];
    expect(typeof pushedUrl).toBe('string');
    const pushedParams = new URLSearchParams(String(pushedUrl).split('?')[1]);
    expect(pushedParams.get('tab')).toBe('ai-gateway');
    expect(pushedParams.get('role')).toBe('builder');
    expect(pushedParams.get('chatroomId')).toBe('room-a');
    expect(screen.getByText('AI Gateway Page Placeholder')).toBeTruthy();

    fireEvent.click(screen.getByRole('link', { name: 'AI Gateway' }));
    expect(pushSpy).toHaveBeenCalledTimes(1);
  });

  it('updates the app on popstate without a reload', () => {
    render(<App />);
    expect(screen.getByText('Logs Page Placeholder')).toBeTruthy();

    setUrl('/?tab=event-stream');
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(screen.getByText('Event Stream Page Placeholder')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Event Stream' }).getAttribute('aria-current')).toBe(
      'page'
    );

    setUrl('/?tab=ai-gateway');
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(screen.getByText('AI Gateway Page Placeholder')).toBeTruthy();

    setUrl('/');
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(screen.getByText('Logs Page Placeholder')).toBeTruthy();
  });

  it('lets modified clicks follow the link naturally', () => {
    const pushSpy = vi.spyOn(window.history, 'pushState');
    render(<App />);
    const link = screen.getByRole('link', { name: 'AI Gateway' });
    const event = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      metaKey: true,
      button: 0,
    });
    // Observe whether the app handler prevented default, then block jsdom navigation.
    let appPreventedDefault: boolean | null = null;
    const observer = (clickEvent: Event) => {
      appPreventedDefault = clickEvent.defaultPrevented;
      clickEvent.preventDefault();
    };
    document.addEventListener('click', observer);
    link.dispatchEvent(event);
    document.removeEventListener('click', observer);
    expect(appPreventedDefault).toBe(false);
    expect(pushSpy).not.toHaveBeenCalled();
    expect(screen.getByText('Logs Page Placeholder')).toBeTruthy();
  });

  it('annotates the AI Gateway link with platform shortcut metadata and no badge', () => {
    setPlatform('MacIntel');
    const mac = render(<App />);
    const macLink = screen.getByRole('link', { name: 'AI Gateway' });
    expect(macLink.getAttribute('title')).toBe('AI Gateway (⌘⇧P)');
    expect(macLink.getAttribute('aria-keyshortcuts')).toBe('Meta+Shift+P');
    expect(macLink.textContent).toBe('AI Gateway');
    expect(screen.getByRole('link', { name: 'Logs' }).getAttribute('title')).toBeNull();
    expect(
      screen.getByRole('link', { name: 'Event Stream' }).getAttribute('aria-keyshortcuts')
    ).toBeNull();
    mac.unmount();

    setPlatform('Win32');
    render(<App />);
    const nonMacLink = screen.getByRole('link', { name: 'AI Gateway' });
    expect(nonMacLink.getAttribute('title')).toBe('AI Gateway (Ctrl+Shift+P)');
    expect(nonMacLink.getAttribute('aria-keyshortcuts')).toBe('Control+Shift+P');
    expect(nonMacLink.textContent).toBe('AI Gateway');
  });
});

describe('App shell AI Gateway shortcut', () => {
  it('switches from Logs on macOS with Meta+Shift+P, preserves params, and focuses the heading', async () => {
    setPlatform('MacIntel');
    setUrl('/?role=builder&chatroomId=room-a');
    const pushSpy = vi.spyOn(window.history, 'pushState');
    render(<App />);
    expect(screen.getByText('Logs Page Placeholder')).toBeTruthy();

    const event = dispatchKeydown({ key: 'p', metaKey: true, shiftKey: true });

    expect(event.defaultPrevented).toBe(true);
    expect(pushSpy).toHaveBeenCalledTimes(1);
    const pushedUrl = String(pushSpy.mock.calls[0]?.[2]);
    const pushedParams = new URLSearchParams(pushedUrl.split('?')[1]);
    expect(pushedParams.get('tab')).toBe('ai-gateway');
    expect(pushedParams.get('role')).toBe('builder');
    expect(pushedParams.get('chatroomId')).toBe('room-a');
    expect(screen.getByText('AI Gateway Page Placeholder')).toBeTruthy();

    const heading = screen.getByRole('heading', { name: 'AI Gateway' });
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
  });

  it('switches from Event Stream on non-Mac with Ctrl+Shift+P', async () => {
    setPlatform('Win32');
    setUrl('/?tab=event-stream');
    const pushSpy = vi.spyOn(window.history, 'pushState');
    render(<App />);
    expect(screen.getByText('Event Stream Page Placeholder')).toBeTruthy();

    const event = dispatchKeydown({ key: 'p', ctrlKey: true, shiftKey: true });

    expect(event.defaultPrevented).toBe(true);
    expect(pushSpy).toHaveBeenCalledTimes(1);
    const pushedUrl = String(pushSpy.mock.calls[0]?.[2]);
    expect(new URLSearchParams(pushedUrl.split('?')[1]).get('tab')).toBe('ai-gateway');
    expect(screen.getByText('AI Gateway Page Placeholder')).toBeTruthy();
    const heading = screen.getByRole('heading', { name: 'AI Gateway' });
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
  });

  it('prevents default and makes no history or focus change when already on AI Gateway', () => {
    setPlatform('MacIntel');
    setUrl('/?tab=ai-gateway');
    const pushSpy = vi.spyOn(window.history, 'pushState');
    render(<App />);
    const blockingFocus = document.body;
    expect(document.activeElement).toBe(blockingFocus);

    const event = dispatchKeydown({ key: 'p', metaKey: true, shiftKey: true });

    expect(event.defaultPrevented).toBe(true);
    expect(pushSpy).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(blockingFocus);
    expect(document.activeElement).not.toBe(screen.getByRole('heading', { name: 'AI Gateway' }));
    expect(screen.getByText('AI Gateway Page Placeholder')).toBeTruthy();
  });

  it('ignores modifier, key, composing, and repeat mismatches without preventing default', () => {
    const cases: { platform: string; init: KeyboardEventInit }[] = [
      { platform: 'Win32', init: { key: 'p', metaKey: true, shiftKey: true } },
      { platform: 'MacIntel', init: { key: 'p', ctrlKey: true, shiftKey: true } },
      { platform: 'MacIntel', init: { key: 'p', metaKey: true, shiftKey: true, altKey: true } },
      { platform: 'MacIntel', init: { key: 'p', metaKey: true } },
      { platform: 'MacIntel', init: { key: 'q', metaKey: true, shiftKey: true } },
      {
        platform: 'MacIntel',
        init: { key: 'p', metaKey: true, shiftKey: true, isComposing: true },
      },
      { platform: 'MacIntel', init: { key: 'p', metaKey: true, shiftKey: true, repeat: true } },
    ];

    for (const testCase of cases) {
      setPlatform(testCase.platform);
      setUrl('/');
      const pushSpy = vi.spyOn(window.history, 'pushState');
      const { unmount } = render(<App />);

      const event = dispatchKeydown(testCase.init);

      expect(event.defaultPrevented).toBe(false);
      expect(pushSpy).not.toHaveBeenCalled();
      expect(screen.getByText('Logs Page Placeholder')).toBeTruthy();
      unmount();
      pushSpy.mockRestore();
    }
  });

  it('works while a text input inside the app has focus', async () => {
    setPlatform('MacIntel');
    const pushSpy = vi.spyOn(window.history, 'pushState');
    render(<App />);
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    expect(document.activeElement).toBe(input);

    const event = dispatchKeydown({ key: 'p', metaKey: true, shiftKey: true }, input);

    expect(event.defaultPrevented).toBe(true);
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByText('AI Gateway Page Placeholder')).toBeTruthy();
    const heading = screen.getByRole('heading', { name: 'AI Gateway' });
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
    input.remove();
  });
});
