// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './App';
import type * as AIGatewayApi from './modules/ai-gateway/api';
import type { AIGatewayEventHandlers, GatewaySnapshot } from './modules/ai-gateway/schemas';

const api = vi.hoisted(() => ({
  fetchAIGatewaySnapshot: vi.fn(),
  fetchAIGatewayModels: vi.fn(),
  subscribeAIGatewayEvents: vi.fn(),
}));

vi.mock('./modules/ai-gateway/api', async (importOriginal) => {
  const actual = await importOriginal<typeof AIGatewayApi>();
  return {
    ...actual,
    fetchAIGatewaySnapshot: api.fetchAIGatewaySnapshot,
    fetchAIGatewayModels: api.fetchAIGatewayModels,
    subscribeAIGatewayEvents: api.subscribeAIGatewayEvents,
  };
});

vi.mock('@/modules/logs/LogsPage', () => ({
  LogsPage: () => <div>Logs Page Placeholder</div>,
}));
vi.mock('@/modules/event-stream/EventStreamPage', () => ({
  EventStreamPage: () => <div>Event Stream Page Placeholder</div>,
}));
vi.mock('@/hooks/use-daemon-health', () => ({
  useDaemonHealth: () => ({
    isLoading: false,
    isError: false,
    data: { port: 41234, service: 'v2-local-web' },
  }),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeSnapshot(): GatewaySnapshot {
  return {
    gateway: { state: 'ready', port: 41234 },
    enabled: false,
    connections: [],
    statuses: [],
    failoverEvents: [],
    traffic: {
      summary: { total: 0, firstAttemptSuccess: 0, failoverSuccess: 0, failed: 0 },
      recent: [],
    },
    keyRotations: { total: 0, recent: [] },
    keyChecks: [],
  };
}

const originalPlatform = window.navigator.platform;

function setPlatform(platform: string) {
  Object.defineProperty(window.navigator, 'platform', { configurable: true, value: platform });
}

function renderApp() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  );
}

function dispatchShortcut() {
  const event = new KeyboardEvent('keydown', {
    key: 'p',
    metaKey: true,
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  setPlatform('MacIntel');
  api.fetchAIGatewaySnapshot.mockReset();
  api.fetchAIGatewayModels.mockReset();
  api.subscribeAIGatewayEvents.mockReset();
  api.subscribeAIGatewayEvents.mockImplementation((_handlers: AIGatewayEventHandlers) => () => {});
});

afterEach(() => {
  cleanup();
  setPlatform(originalPlatform);
  vi.restoreAllMocks();
});

describe('App shortcut focus into a loading AI Gateway page', () => {
  it('focuses the mounted heading after the first snapshot resolves without another push', async () => {
    const pending = deferred<{ ok: true; data: GatewaySnapshot }>();
    api.fetchAIGatewaySnapshot.mockReturnValue(pending.promise);
    const pushSpy = vi.spyOn(window.history, 'pushState');
    renderApp();

    dispatchShortcut();

    expect(screen.getByLabelText('Loading AI Gateway')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'AI Gateway' })).toBeNull();
    expect(screen.queryByText('Gateway traffic')).toBeNull();
    expect(screen.queryByText('Recent traffic')).toBeNull();
    expect(pushSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve({ ok: true, data: makeSnapshot() });
    });

    const heading = await screen.findByRole('heading', { name: 'AI Gateway' });
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
    expect(heading.id).toBe('ai-gateway-heading');
    expect(heading.tagName).toBe('H2');
    expect(heading.getAttribute('tabindex')).toBe('-1');
    expect(pushSpy).toHaveBeenCalledTimes(1);
  });

  it('drops a pending focus request when the user leaves AI Gateway before the heading mounts', async () => {
    const pending = deferred<{ ok: true; data: GatewaySnapshot }>();
    api.fetchAIGatewaySnapshot.mockReturnValue(pending.promise);
    renderApp();

    dispatchShortcut();
    expect(screen.getByLabelText('Loading AI Gateway')).toBeTruthy();

    fireEvent.click(screen.getByRole('link', { name: 'Event Stream' }));
    expect(screen.getByText('Event Stream Page Placeholder')).toBeTruthy();

    await act(async () => {
      pending.resolve({ ok: true, data: makeSnapshot() });
    });

    fireEvent.click(screen.getByRole('link', { name: 'AI Gateway' }));
    const heading = await screen.findByRole('heading', { name: 'AI Gateway' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(document.activeElement).not.toBe(heading);
  });
});
