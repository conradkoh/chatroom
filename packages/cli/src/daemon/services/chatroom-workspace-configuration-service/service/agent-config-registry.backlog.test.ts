import { getFunctionName } from 'convex/server';
import { describe, expect, test, vi } from 'vitest';

import { createAgentConfigRegistry } from './agent-config-registry.js';
import { api } from '../../../../api.js';

/**
 * Regression evidence for the "no agent config" false negative.
 *
 * The daemon reports `no_agent_config` when `state()` returns `absent`. A
 * pending config inbox event that waits behind the registry's serial reconcile
 * chain is not marked pending yet, so `state()` reports `absent` for a slot
 * whose saved config the web UI shows.
 *
 * The chain also grows on every pending-list change: each change enqueues a
 * reconcile that re-acknowledges every row in its captured snapshot.
 */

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
    status: 'pending',
    createdAt: overrides._creationTime,
    ...overrides,
  };
}

/** Transport fake at the gateway port with a controllable acknowledgement gate. */
function createHarness(seed: { latest?: Row[]; pending?: Row[] } = {}) {
  const latest = seed.latest ?? [];
  const pending = seed.pending ?? [];
  const processed: string[] = [];
  let gate: Promise<void> | undefined;
  let onAckStarted: (() => void) | undefined;
  let release: () => void = () => undefined;

  const backend = {
    query: vi.fn(async (fn: unknown) => {
      const name = getFunctionName(fn as never);
      if (name === getFunctionName(api.daemon.agentConfigInbox.listLatest)) return latest;
      if (name === getFunctionName(api.daemon.agentConfigInbox.listPending)) return pending;
      throw new Error(`unexpected query ${name}`);
    }),
    mutation: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      if (
        getFunctionName(fn as never) !== getFunctionName(api.daemon.agentConfigInbox.markProcessed)
      ) {
        throw new Error('unexpected mutation');
      }
      onAckStarted?.();
      if (gate) await gate;
      processed.push(String(args.eventId));
      return { processed: true };
    }),
  };

  return {
    backend,
    processed,
    blockAcks(started: () => void) {
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      onAckStarted = started;
    },
    releaseAcks() {
      gate = undefined;
      onAckStarted = undefined;
      release();
    },
  };
}

function createRegistry(backend: ReturnType<typeof createHarness>['backend']) {
  return createAgentConfigRegistry({ sessionId: 'session-1', machineId: 'machine-1', backend });
}

/** Live-watch stub: the test decides when the pending snapshot is delivered. */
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
  return {
    wsClient,
    fire: (rows: Row[]) => push?.(rows),
  };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('AgentConfigRegistry reconcile backlog', () => {
  test('state is syncing, not absent, while a pending config event waits behind the chain', async () => {
    const harness = createHarness();
    const registry = createRegistry(harness.backend);
    const watch = createWatchStub();
    await registry.start(watch.wsClient as never);

    // Boot replay completes with an empty pending list.
    watch.fire([]);
    await tick();
    expect(registry.state?.('room-1', 'builder')).toBe('absent');

    let ackStarted!: () => void;
    const ackStartedPromise = new Promise<void>((resolve) => {
      ackStarted = resolve;
    });
    harness.blockAcks(ackStarted);

    const firstRoomEvent = row({ _id: 'a', _creationTime: 100, workingDir: '/repo/a' });
    watch.fire([firstRoomEvent]);
    await ackStartedPromise;

    // The first room's event is applied and its acknowledgement is in flight.
    expect(registry.state?.('room-1', 'builder')).toBe('syncing');

    // A saved config for another room arrives while the chain is busy. Its
    // inbox event exists in the backend, but the chained reconcile has not run.
    const secondRoomEvent = row({
      _id: 'b',
      _creationTime: 200,
      chatroomId: 'room-2',
      workingDir: '/repo/b',
    });
    watch.fire([firstRoomEvent, secondRoomEvent]);
    await tick();

    // The slot has a saved config that is waiting to be applied: the daemon
    // must report `syncing` (a wait), never `absent` (no_agent_config).
    expect(registry.state?.('room-2', 'builder')).toBe('syncing');

    harness.releaseAcks();
    await tick();
    await tick();
    expect(registry.state?.('room-2', 'builder')).toBe('ready');
    registry.stop();
  });

  test('the pending watch does not re-acknowledge events when the pending list changes', async () => {
    const harness = createHarness();
    const registry = createRegistry(harness.backend);
    const watch = createWatchStub();
    await registry.start(watch.wsClient as never);

    watch.fire([]);
    await tick();

    let ackStarted!: () => void;
    const ackStartedPromise = new Promise<void>((resolve) => {
      ackStarted = resolve;
    });
    harness.blockAcks(ackStarted);

    const first = row({ _id: 'a', _creationTime: 100, workingDir: '/repo/a' });
    const second = row({
      _id: 'b',
      _creationTime: 200,
      chatroomId: 'room-2',
      workingDir: '/repo/b',
    });

    watch.fire([first]);
    await ackStartedPromise;

    // A second pending event arrives before the first acknowledgement lands, so
    // the watch delivers the new pending snapshot.
    watch.fire([first, second]);

    harness.releaseAcks();
    await tick();
    await tick();
    await tick();

    expect([...harness.processed].sort()).toEqual(['a', 'b']);
    registry.stop();
  });
});
