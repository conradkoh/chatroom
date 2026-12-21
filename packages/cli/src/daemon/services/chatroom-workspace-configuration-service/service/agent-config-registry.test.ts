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
  };
}

function createRegistry(backend: ReturnType<typeof createBackend>['backend']) {
  return createAgentConfigRegistry({
    sessionId: 'session-1',
    machineId: 'machine-1',
    backend,
  });
}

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
    await new Promise((resolve) => setTimeout(resolve, 0));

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
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(registry.get('room-1', 'builder', '/repo/a')).toMatchObject({ model: 'model-a' });

    registry.stop();
    expect(unsubscribe).toHaveBeenCalledTimes(1);

    // The stopped watch must not reach the registry.
    watchers[0]?.([row({ _id: 'b', _creationTime: 200, workingDir: '/repo/b', model: 'model-b' })]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(registry.get('room-1', 'builder', '/repo/b')).toBeUndefined();
    // Only the snapshot taken before stop() was applied and acked.
    expect(harness.processed).toEqual(['a']);
  });
});
