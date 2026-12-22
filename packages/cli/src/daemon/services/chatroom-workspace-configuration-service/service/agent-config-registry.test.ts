import { getFunctionName } from 'convex/server';
import { describe, expect, test, vi } from 'vitest';

import { createAgentConfigRegistry } from './agent-config-registry.js';
import { api } from '../../../../api.js';
import { createAgentConfigInboxFeed } from '../../../inbound/state-feed/agent-config-inbox-feed.js';

interface Row {
  _id: string;
  _creationTime: number;
  machineId: string;
  chatroomId: string;
  role: string;
  agentType: 'remote';
  agentHarness: string;
  model: string;
  workingDir: string;
  status: 'pending' | 'processed';
  createdAt: number;
}

function row(overrides: Partial<Row> & Pick<Row, '_id' | '_creationTime' | 'workingDir'>): Row {
  return {
    machineId: 'machine-1',
    chatroomId: 'room-1',
    role: 'builder',
    agentType: 'remote',
    agentHarness: 'opencode-sdk',
    model: 'model-default',
    status: 'processed',
    createdAt: overrides._creationTime,
    ...overrides,
  };
}

/**
 * Transport fake at the gateway port. Each query/mutation is matched by the
 * generated API reference so the registry's real wiring is exercised.
 */
function createBackend(seed: { latest: Row[]; pending?: Row[] }) {
  let latest = seed.latest;
  let pending = seed.pending ?? [];
  const processed: string[] = [];
  let ackGate: Promise<void> | undefined;
  let onAckStarted: (() => void) | undefined;
  let releaseAckGate: () => void = () => undefined;
  const backend = {
    query: vi.fn(async (fn: unknown) => {
      const name = getFunctionName(fn as never);
      if (name === getFunctionName(api.daemon.agentConfigInbox.listLatest)) return latest;
      if (name === getFunctionName(api.daemon.agentConfigInbox.listPending)) return pending;
      throw new Error(`unexpected query ${name}`);
    }),
    mutation: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      if (
        getFunctionName(fn as never) === getFunctionName(api.daemon.agentConfigInbox.markProcessed)
      ) {
        onAckStarted?.();
        if (ackGate) await ackGate;
        processed.push(String(args.eventId));
        return { processed: true };
      }
      throw new Error('unexpected mutation');
    }),
  };
  return {
    backend,
    processed,
    setPending: (rows: Row[]) => {
      pending = rows;
    },
    setLatest: (rows: Row[]) => {
      latest = rows;
    },
    /** Holds every acknowledgement in flight and signals when one starts. */
    blockAcks(started: () => void) {
      ackGate = new Promise<void>((resolve) => {
        releaseAckGate = resolve;
      });
      onAckStarted = started;
    },
    releaseAcks() {
      ackGate = undefined;
      onAckStarted = undefined;
      releaseAckGate();
    },
  };
}

function createRegistry(backend: ReturnType<typeof createBackend>['backend']) {
  return createAgentConfigRegistry({
    sessionId: 'session-1',
    machineId: 'machine-1',
    backend,
  });
}

/** Live-watch stub: the test decides when a pending snapshot is delivered. */
function createWatchStub() {
  let push: ((rows: Row[]) => void) | undefined;
  const wsClient = {
    onUpdate: (
      _query: unknown,
      _args: unknown,
      onData: (rows: Row[]) => void,
      _onError?: (error: unknown) => void
    ) => {
      push = onData;
      return () => {
        push = undefined;
      };
    },
  };
  const feed = createAgentConfigInboxFeed({
    wsClient: wsClient as never,
    sessionId: 'session-1',
    machineId: 'machine-1',
  });
  return {
    feed,
    fire: (rows: Row[]) => push?.(rows),
  };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('AgentConfigRegistry', () => {
  test('rehydrates every directory from the processed replay and keeps the newest role-only entry', async () => {
    const harness = createBackend({
      latest: [
        row({ _id: 'a', _creationTime: 100, workingDir: '/repo/a', model: 'model-a' }),
        row({ _id: 'b', _creationTime: 200, workingDir: '/repo/b', model: 'model-b' }),
      ],
    });
    const registry = createRegistry(harness.backend);

    await registry.start();

    expect(registry.get('room-1', 'builder', '/repo/a')).toMatchObject({ model: 'model-a' });
    expect(registry.get('room-1', 'builder', '/repo/b')).toMatchObject({ model: 'model-b' });
    // Role-only reads resolve to the newest directory.
    expect(registry.get('room-1', 'builder')).toMatchObject({ model: 'model-b' });
    // Processed rows are already acknowledged; boot replay only rehydrates state.
    expect(harness.processed).toEqual([]);
  });

  test('an older pending directory event cannot move the role-only pointer backwards', async () => {
    const harness = createBackend({
      latest: [
        row({ _id: 'a', _creationTime: 100, workingDir: '/repo/a', model: 'model-a' }),
        row({ _id: 'b', _creationTime: 200, workingDir: '/repo/b', model: 'model-b' }),
      ],
    });
    const registry = createRegistry(harness.backend);

    await registry.start();
    expect(registry.get('room-1', 'builder')).toMatchObject({ model: 'model-b' });

    // B is newer at 200, but A's pending event at 150 updates A's own slot.
    harness.setPending([
      row({
        _id: 'a2',
        _creationTime: 150,
        workingDir: '/repo/a',
        model: 'model-a2',
        status: 'pending',
      }),
    ]);
    await registry.start();

    expect(registry.get('room-1', 'builder', '/repo/a')).toMatchObject({ model: 'model-a2' });
    expect(registry.get('room-1', 'builder')).toMatchObject({ model: 'model-b' });
    expect(registry.get('room-1', 'builder', '/repo/b')).toMatchObject({ model: 'model-b' });
  });

  test('pending rows are applied, acknowledged once each, and expose syncing, ready, and absent', async () => {
    const pendingRows = [
      row({
        _id: 'p1',
        _creationTime: 100,
        workingDir: '/repo/a',
        model: 'model-a',
        status: 'pending',
      }),
      row({
        _id: 'p2',
        _creationTime: 200,
        workingDir: '/repo/b',
        model: 'model-b',
        status: 'pending',
      }),
    ];
    const harness = createBackend({ latest: [], pending: pendingRows });
    let releaseAcks!: () => void;
    const ackGate = new Promise<void>((resolve) => {
      releaseAcks = resolve;
    });
    let firstAckStarted!: () => void;
    const acksStarted = new Promise<void>((resolve) => {
      firstAckStarted = resolve;
    });
    const originalMutation = harness.backend.mutation.getMockImplementation();
    harness.backend.mutation.mockImplementation(
      async (fn: unknown, args: Record<string, unknown>) => {
        const result = originalMutation?.(fn, args);
        firstAckStarted();
        await ackGate;
        return result as Promise<{ processed: boolean }>;
      }
    );
    const registry = createRegistry(harness.backend);

    const startPromise = registry.start();
    await acksStarted;

    // Applied state is readable while pending acknowledgements are still in flight.
    expect(registry.get('room-1', 'builder', '/repo/a')).toMatchObject({ model: 'model-a' });
    expect(registry.get('room-1', 'builder', '/repo/b')).toMatchObject({ model: 'model-b' });
    expect(registry.state?.('room-1', 'builder', '/repo/a')).toBe('syncing');
    expect(registry.state?.('room-1', 'builder', '/unknown')).toBe('syncing');

    releaseAcks();
    await startPromise;

    expect(harness.processed.sort()).toEqual(['p1', 'p2']);
    expect(registry.state?.('room-1', 'builder', '/repo/a')).toBe('ready');
    expect(registry.state?.('room-1', 'builder', '/repo/b')).toBe('ready');
    expect(registry.state?.('room-1', 'builder', '/repo/missing')).toBe('absent');
  });

  test('a failed pending acknowledgement retries until the backend confirms', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const harness = createBackend({
        latest: [],
        pending: [
          row({
            _id: 'p1',
            _creationTime: 100,
            workingDir: '/repo/a',
            model: 'model-a',
            status: 'pending',
          }),
        ],
      });
      const originalMutation = harness.backend.mutation.getMockImplementation();
      let failedOnce = false;
      harness.backend.mutation.mockImplementation(
        async (fn: unknown, args: Record<string, unknown>) => {
          if (!failedOnce) {
            failedOnce = true;
            throw new Error('network blip');
          }
          return (await originalMutation?.(fn, args)) as { processed: boolean };
        }
      );
      const registry = createRegistry(harness.backend);

      const startPromise = registry.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(registry.get('room-1', 'builder', '/repo/a')).toMatchObject({ model: 'model-a' });
      expect(registry.state?.('room-1', 'builder', '/repo/a')).toBe('syncing');
      expect(harness.processed).toEqual([]);

      await vi.advanceTimersByTimeAsync(1_000);
      await startPromise;

      expect(harness.processed).toEqual(['p1']);
      expect(registry.state?.('room-1', 'builder', '/repo/a')).toBe('ready');
      expect(registry.state?.('room-1', 'builder', '/repo/missing')).toBe('absent');
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  test('acknowledges a large pending batch with bounded concurrency', async () => {
    const pendingRows = Array.from({ length: 40 }, (_, index) =>
      row({
        _id: `p${index}`,
        _creationTime: index + 1,
        workingDir: `/repo/${index}`,
        status: 'pending',
      })
    );
    const harness = createBackend({ latest: [], pending: pendingRows });
    let inFlight = 0;
    let maxInFlight = 0;
    const originalMutation = harness.backend.mutation.getMockImplementation();
    harness.backend.mutation.mockImplementation(
      async (fn: unknown, args: Record<string, unknown>) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 1));
        inFlight -= 1;
        return (await originalMutation?.(fn, args)) as { processed: boolean };
      }
    );
    const registry = createRegistry(harness.backend);

    await registry.start();

    expect(harness.processed).toHaveLength(pendingRows.length);
    expect(new Set(harness.processed)).toEqual(new Set(pendingRows.map((r) => r._id)));
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(8);
    expect(registry.state?.('room-1', 'builder', '/repo/0')).toBe('ready');
  });

  test('the live watch boot replay also keeps every directory', async () => {
    const harness = createBackend({
      latest: [
        row({ _id: 'a', _creationTime: 100, workingDir: '/repo/a', model: 'model-a' }),
        row({ _id: 'b', _creationTime: 200, workingDir: '/repo/b', model: 'model-b' }),
      ],
    });
    const registry = createRegistry(harness.backend);
    const wsClient = {
      onUpdate: (
        _query: unknown,
        _args: unknown,
        onData: (rows: Row[]) => void,
        _onError?: (error: unknown) => void
      ) => {
        onData([]);
        return () => {};
      },
    };
    const feed = createAgentConfigInboxFeed({
      wsClient: wsClient as never,
      sessionId: 'session-1',
      machineId: 'machine-1',
    });

    await registry.start(feed);
    await tick();

    expect(registry.get('room-1', 'builder', '/repo/a')).toMatchObject({ model: 'model-a' });
    expect(registry.get('room-1', 'builder', '/repo/b')).toMatchObject({ model: 'model-b' });
    registry.stop();
  });

  test('stop() detaches the feed, so a later snapshot is not applied', async () => {
    const harness = createBackend({ latest: [] });
    const registry = createRegistry(harness.backend);
    const watchers: ((rows: Row[]) => void)[] = [];
    const unsubscribe = vi.fn();
    const wsClient = {
      onUpdate: (_query: unknown, _args: unknown, onData: (rows: Row[]) => void) => {
        watchers.push(onData);
        return unsubscribe;
      },
    };
    const feed = createAgentConfigInboxFeed({
      wsClient: wsClient as never,
      sessionId: 'session-1',
      machineId: 'machine-1',
    });

    await registry.start(feed);
    watchers[0]?.([row({ _id: 'a', _creationTime: 100, workingDir: '/repo/a', model: 'model-a' })]);
    await tick();
    expect(registry.get('room-1', 'builder', '/repo/a')).toMatchObject({ model: 'model-a' });

    registry.stop();
    expect(unsubscribe).toHaveBeenCalledTimes(1);

    // The stopped watch must not reach the registry.
    watchers[0]?.([row({ _id: 'b', _creationTime: 200, workingDir: '/repo/b', model: 'model-b' })]);
    await tick();
    expect(registry.get('room-1', 'builder', '/repo/b')).toBeUndefined();
    // Only the snapshot taken before stop() was applied and acked.
    expect(harness.processed).toEqual(['a']);
  });

  test('state is syncing, not absent, while a queued config event waits for its snapshot', async () => {
    const harness = createBackend({ latest: [] });
    const registry = createRegistry(harness.backend);
    const watch = createWatchStub();
    await registry.start(watch.feed);

    // Boot replay completes with an empty pending list.
    watch.fire([]);
    await tick();
    expect(registry.state?.('room-1', 'builder')).toBe('absent');

    let ackStarted!: () => void;
    const ackStartedPromise = new Promise<void>((resolve) => {
      ackStarted = resolve;
    });
    harness.blockAcks(ackStarted);

    const firstRoomEvent = row({
      _id: 'a',
      _creationTime: 100,
      workingDir: '/repo/a',
      status: 'pending',
    });
    watch.fire([firstRoomEvent]);
    await ackStartedPromise;

    // The first room's event is applied and its acknowledgement is in flight.
    expect(registry.state?.('room-1', 'builder')).toBe('syncing');

    // A saved config for another room arrives while the chain is busy. Its
    // inbox event is queued, but its reconcile has not run yet.
    const secondRoomEvent = row({
      _id: 'b',
      _creationTime: 200,
      chatroomId: 'room-2',
      workingDir: '/repo/b',
      status: 'pending',
    });
    watch.fire([firstRoomEvent, secondRoomEvent]);
    await tick();

    // The slot has a saved config waiting to apply: report `syncing` (a wait),
    // never `absent` (no agent config).
    expect(registry.state?.('room-2', 'builder')).toBe('syncing');

    harness.releaseAcks();
    await tick();
    await tick();
    expect(registry.state?.('room-2', 'builder')).toBe('ready');
    registry.stop();
  });

  test('a repeat pending snapshot does not re-acknowledge events', async () => {
    const harness = createBackend({ latest: [] });
    const registry = createRegistry(harness.backend);
    const watch = createWatchStub();
    await registry.start(watch.feed);

    watch.fire([]);
    await tick();

    let ackStarted!: () => void;
    const ackStartedPromise = new Promise<void>((resolve) => {
      ackStarted = resolve;
    });
    harness.blockAcks(ackStarted);

    const first = row({
      _id: 'a',
      _creationTime: 100,
      workingDir: '/repo/a',
      status: 'pending',
    });
    const second = row({
      _id: 'b',
      _creationTime: 200,
      chatroomId: 'room-2',
      workingDir: '/repo/b',
      status: 'pending',
    });

    watch.fire([first]);
    await ackStartedPromise;

    // A new pending event arrives before the first acknowledgement lands, so
    // the watch delivers a newer snapshot.
    watch.fire([first, second]);

    harness.releaseAcks();
    await tick();
    await tick();
    await tick();

    expect([...harness.processed].sort()).toEqual(['a', 'b']);
    registry.stop();
  });

  test('a foreign-machine pending event is acknowledged and retried but marks no slot syncing', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const foreign = row({
        _id: 'f1',
        _creationTime: 100,
        workingDir: '/repo/a',
        machineId: 'machine-2',
        status: 'pending',
      });
      const harness = createBackend({ latest: [], pending: [foreign] });
      const originalMutation = harness.backend.mutation.getMockImplementation();
      let failedOnce = false;
      harness.backend.mutation.mockImplementation(
        async (fn: unknown, args: Record<string, unknown>) => {
          if (!failedOnce) {
            failedOnce = true;
            throw new Error('network blip');
          }
          return (await originalMutation?.(fn, args)) as { processed: boolean };
        }
      );
      const registry = createRegistry(harness.backend);

      const startPromise = registry.start();
      await vi.advanceTimersByTimeAsync(0);
      await startPromise;

      // A foreign event opens no slot: the role stays absent, and the failed
      // acknowledgement retries until the backend confirms.
      expect(registry.state?.('room-1', 'builder')).toBe('absent');
      expect(harness.processed).toEqual([]);

      await vi.advanceTimersByTimeAsync(1_000);

      expect(harness.processed).toEqual(['f1']);
      expect(registry.state?.('room-1', 'builder')).toBe('absent');
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});
