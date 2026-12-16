// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './App';

vi.mock('@/modules/logs/LogsPage', () => ({
  LogsPage: () => <div>Logs Page Placeholder</div>,
}));
vi.mock('@/modules/event-stream/EventStreamPage', () => ({
  EventStreamPage: () => <div>Event Stream Page Placeholder</div>,
}));
vi.mock('@/modules/ai-gateway', () => ({
  AIGatewayPage: () => <div>AI Gateway Page Placeholder</div>,
}));
vi.mock('@/hooks/use-daemon-health', () => ({
  useDaemonHealth: () => ({
    isLoading: false,
    isError: false,
    data: { port: 41234, service: 'v2-local-web' },
  }),
}));

function setUrl(url: string) {
  window.history.replaceState(null, '', url);
}

beforeEach(() => {
  setUrl('/');
});

afterEach(() => {
  cleanup();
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
    expect(links[2]?.getAttribute('aria-keyshortcuts')).toBeNull();
    expect(links[2]?.getAttribute('title')).toBeNull();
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
});
