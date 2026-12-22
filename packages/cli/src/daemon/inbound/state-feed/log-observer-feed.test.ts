import type { ConvexClient } from 'convex/browser';
import { getFunctionName } from 'convex/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createLogObserverFeed } from './log-observer-feed.js';
import { api } from '../../../api.js';
import type { InboundSourceDeps } from '../contract.js';

type WatchCall = {
  query: unknown;
  args: unknown;
  onValue: (raw: unknown) => void;
  onError: (error: Error) => void;
};

/** Convex port fake: captures each `onUpdate` call and one unsubscribe spy. */
function createFakeWsClient() {
  const watches: WatchCall[] = [];
  const unsubscribe = vi.fn();
  const onUpdate = vi.fn(
    (
      query: unknown,
      args: unknown,
      onValue: (raw: unknown) => void,
      onError: (error: Error) => void
    ) => {
      watches.push({ query, args, onValue, onError });
      return unsubscribe;
    }
  );
  return {
    wsClient: { onUpdate } as unknown as ConvexClient,
    onUpdate,
    unsubscribe,
    watches,
  };
}

function feedFor(wsClient: ConvexClient) {
  const deps: InboundSourceDeps = {
    wsClient,
    sessionId: 'session-1',
    machineId: 'machine-1',
  };
  return createLogObserverFeed(deps);
}

describe('createLogObserverFeed', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('starts one watch for the first listener and publishes observed runs', () => {
    const { wsClient, onUpdate, watches } = createFakeWsClient();
    const feed = feedFor(wsClient);
    const listener = vi.fn();

    expect(onUpdate).not.toHaveBeenCalled();
    feed.subscribe(listener);

    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(getFunctionName(watches[0]!.query as never)).toBe(
      getFunctionName(api.daemon.commands.listRunsWithLogObservers as never)
    );
    expect(watches[0]!.args).toEqual({ sessionId: 'session-1', machineId: 'machine-1' });

    watches[0]!.onValue([{ _id: 'run-1', pendingFullOutputSync: true }]);
    expect(listener).toHaveBeenCalledWith({
      kind: 'snapshot',
      runs: [{ runId: 'run-1', pendingFullOutputSync: true }],
    });
  });

  it('rejects a malformed payload and keeps the prior state without notifying', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { wsClient, watches } = createFakeWsClient();
    const feed = feedFor(wsClient);
    const listener = vi.fn();
    feed.subscribe(listener);

    watches[0]!.onValue(null);
    watches[0]!.onValue([{ _id: 42 }]);

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('subscription error'));
    expect(listener).not.toHaveBeenCalled();
  });

  it('does not notify twice for an identical consecutive snapshot', () => {
    const { wsClient, watches } = createFakeWsClient();
    const feed = feedFor(wsClient);
    const listener = vi.fn();
    feed.subscribe(listener);

    watches[0]!.onValue([{ _id: 'run-1', pendingFullOutputSync: false }]);
    watches[0]!.onValue([{ _id: 'run-1', pendingFullOutputSync: false }]);
    expect(listener).toHaveBeenCalledTimes(1);

    watches[0]!.onValue([]);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('shares one watch across listeners, stops at zero, and starts a new watch later', () => {
    const { wsClient, onUpdate, unsubscribe, watches } = createFakeWsClient();
    const feed = feedFor(wsClient);
    const first = vi.fn();
    const second = vi.fn();

    const offFirst = feed.subscribe(first);
    const offSecond = feed.subscribe(second);
    expect(onUpdate).toHaveBeenCalledTimes(1);

    offFirst();
    expect(unsubscribe).not.toHaveBeenCalled();
    watches[0]!.onValue([{ _id: 'run-1', pendingFullOutputSync: false }]);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);

    offSecond();
    offSecond();
    expect(unsubscribe).toHaveBeenCalledTimes(1);

    feed.subscribe(first);
    expect(onUpdate).toHaveBeenCalledTimes(2);
  });
});
