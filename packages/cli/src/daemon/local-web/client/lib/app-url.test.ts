import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildAppUrl,
  pushAppUrlParams,
  readChatroomIdFromSearch,
  readTabFromSearch,
  replaceAppUrlParams,
} from './app-url';

function stubWindow(pathname: string, search: string) {
  const location = { pathname, search };
  const pushState = vi.fn((_state: unknown, _title: string, url: string) => {
    const [nextPathname, nextSearch = ''] = url.split('?');
    location.pathname = nextPathname ?? '/';
    location.search = nextSearch ? `?${nextSearch}` : '';
  });
  const replaceState = vi.fn((_state: unknown, _title: string, url: string) => {
    const [nextPathname, nextSearch = ''] = url.split('?');
    location.pathname = nextPathname ?? '/';
    location.search = nextSearch ? `?${nextSearch}` : '';
  });
  vi.stubGlobal('window', { location, history: { pushState, replaceState } });
  return { location, pushState, replaceState };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('app URL helpers', () => {
  it('reads tab values including ai-gateway and falls back to logs', () => {
    expect(readTabFromSearch('?tab=ai-gateway')).toBe('ai-gateway');
    expect(readTabFromSearch('?tab=event-stream')).toBe('event-stream');
    expect(readTabFromSearch('?tab=logs')).toBe('logs');
    expect(readTabFromSearch('')).toBe('logs');
    expect(readTabFromSearch('?tab=unknown')).toBe('logs');
    expect(readTabFromSearch('?role=builder')).toBe('logs');
  });

  it('reads chatroomId', () => {
    expect(readChatroomIdFromSearch('?chatroomId=room-a')).toBe('room-a');
    expect(readChatroomIdFromSearch('')).toBeUndefined();
  });

  it('builds app hrefs with the tab set explicitly and params preserved', () => {
    stubWindow('/', '?role=builder&chatroomId=room-a');
    expect(buildAppUrl('logs')).toBe('/?role=builder&chatroomId=room-a&tab=logs');
    expect(buildAppUrl('event-stream')).toBe('/?role=builder&chatroomId=room-a&tab=event-stream');
    expect(buildAppUrl('ai-gateway')).toBe('/?role=builder&chatroomId=room-a&tab=ai-gateway');
  });

  it('pushes app navigation and preserves unrelated params', () => {
    const { location, pushState, replaceState } = stubWindow('/', '?role=builder');
    pushAppUrlParams({ tab: 'ai-gateway' });
    expect(pushState).toHaveBeenCalledTimes(1);
    expect(pushState).toHaveBeenCalledWith(null, '', '/?role=builder&tab=ai-gateway');
    expect(replaceState).not.toHaveBeenCalled();
    expect(location.search).toBe('?role=builder&tab=ai-gateway');

    pushAppUrlParams({ tab: 'ai-gateway', chatroomId: 'room-a' });
    expect(location.search).toBe('?role=builder&tab=ai-gateway&chatroomId=room-a');

    pushAppUrlParams({ tab: 'logs', chatroomId: null });
    expect(location.search).toBe('?role=builder&tab=logs');
  });

  it('updates app params through replaceState while preserving unrelated params', () => {
    const { location, replaceState, pushState } = stubWindow('/', '?role=builder');
    replaceAppUrlParams({ tab: 'event-stream', chatroomId: 'room-a' });
    expect(pushState).not.toHaveBeenCalled();
    expect(replaceState).toHaveBeenCalledTimes(1);
    expect(location.search).toBe('?role=builder&tab=event-stream&chatroomId=room-a');

    replaceAppUrlParams({ tab: 'ai-gateway' });
    expect(location.search).toBe('?role=builder&tab=ai-gateway&chatroomId=room-a');

    replaceAppUrlParams({ tab: 'logs', chatroomId: null });
    expect(location.search).toBe('?role=builder');
  });
});
