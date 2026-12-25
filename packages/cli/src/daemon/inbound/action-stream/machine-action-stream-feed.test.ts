import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ConvexClient } from 'convex/browser';
import { getFunctionName } from 'convex/server';
import { describe, expect, it, vi } from 'vitest';

import { createMachineActionStreamFeed } from './machine-action-stream-feed.js';
import { api } from '../../../api.js';
import { createMachineActionStream } from '../../domain/usecase/sync-machine-action-stream.js';
import { createNodeMachineActionRuntime } from '../../infrastructure/runtime/node-machine-action-runtime.js';
import type { InboundSourceDeps } from '../contract.js';

const cliPackageRoot = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

const HEAD = { streamId: 'stream-1', seq: 4, acknowledgedSeq: 2 };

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
  return createMachineActionStreamFeed(deps);
}

describe('createMachineActionStreamFeed', () => {
  it('starts one head watch for the first listener and publishes the parsed head', () => {
    const { wsClient, onUpdate, watches } = createFakeWsClient();
    const feed = feedFor(wsClient);
    const listener = vi.fn();

    expect(onUpdate).not.toHaveBeenCalled();
    feed.subscribe(listener);

    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(getFunctionName(watches[0]!.query as never)).toBe(
      getFunctionName(api.daemon.machineActionStream.getHead as never)
    );
    expect(watches[0]!.args).toEqual({ sessionId: 'session-1', machineId: 'machine-1' });

    watches[0]!.onValue(HEAD);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(HEAD);
  });

  it('rejects a malformed head and keeps the prior state without notifying', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { wsClient, watches } = createFakeWsClient();
      const feed = feedFor(wsClient);
      const listener = vi.fn();
      feed.subscribe(listener);

      watches[0]!.onValue({ streamId: 'stream-1', seq: 'not-a-number', acknowledgedSeq: 0 });
      watches[0]!.onValue({ seq: 4, acknowledgedSeq: 2 });
      watches[0]!.onValue({ streamId: '', seq: 4, acknowledgedSeq: 2 });

      expect(warn).toHaveBeenCalledWith(expect.stringContaining('subscription error'));
      expect(listener).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('does not notify twice for an identical consecutive head', () => {
    const { wsClient, watches } = createFakeWsClient();
    const feed = feedFor(wsClient);
    const listener = vi.fn();
    feed.subscribe(listener);

    watches[0]!.onValue(HEAD);
    watches[0]!.onValue(HEAD);
    expect(listener).toHaveBeenCalledTimes(1);

    watches[0]!.onValue({ ...HEAD, seq: 5 });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('notifies when the stream identity changes at the same seq and acknowledgedSeq', () => {
    const { wsClient, watches } = createFakeWsClient();
    const feed = feedFor(wsClient);
    const listener = vi.fn();
    feed.subscribe(listener);

    watches[0]!.onValue(HEAD);
    const replaced = { ...HEAD, streamId: 'stream-2' };
    watches[0]!.onValue(replaced);

    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenLastCalledWith(replaced);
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
    watches[0]!.onValue(HEAD);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);

    offSecond();
    offSecond();
    expect(unsubscribe).toHaveBeenCalledTimes(1);

    feed.subscribe(first);
    expect(onUpdate).toHaveBeenCalledTimes(2);
  });

  it('the stream consumer does not own the watch, and the feed owns the query', () => {
    const consumerSource = readFileSync(
      join(cliPackageRoot, 'src/daemon/domain/usecase/sync-machine-action-stream.ts'),
      'utf8'
    );
    expect(consumerSource).not.toMatch(/\.onUpdate\(/);
    expect(consumerSource).not.toContain('api.daemon.machineActionStream.getHead');

    const feedSource = readFileSync(
      join(cliPackageRoot, 'src/daemon/inbound/action-stream/machine-action-stream-feed.ts'),
      'utf8'
    );
    expect(feedSource).toContain('api.daemon.machineActionStream.getHead');
  });

  it('the consumer subscribes through the injected feed port', async () => {
    const { wsClient, watches } = createFakeWsClient();
    const feed = feedFor(wsClient);
    const applied: number[] = [];
    const stream = createMachineActionStream({
      machineId: 'machine-1',
      runtime: createNodeMachineActionRuntime(),
      gateway: {
        getHead: async () => ({ streamId: 'stream-1', seq: 0, acknowledgedSeq: 0 }),
        listAfterSeq: async () => ({
          streamId: 'stream-1',
          entries: [] as { seq: number; kind: string }[],
          hasMore: false,
        }),
        acknowledge: async () => ({ streamId: 'stream-1', acknowledgedSeq: 0 }),
      },
      store: { get: () => null, save: () => undefined },
      applier: {
        reset: () => undefined,
        apply: async (entry) => {
          applied.push(entry.seq);
        },
      },
    });

    await stream.start(feed);
    expect(watches).toHaveLength(1);
    stream.stop();
  });
});
