import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getFunctionName } from 'convex/server';
import { describe, expect, test, vi } from 'vitest';

import { createAgentConfigRegistry, type AgentConfigRegistry } from './agent-config-registry.js';
import { createAgentConfigStreamApplier } from './agent-config-stream-applier.js';
import { api } from '../../../../api.js';
import { createConvexMachineActionStreamGateway } from '../../../inbound/action-stream/convex-machine-action-stream-gateway.js';
import { createMachineActionStreamFeed } from '../../../inbound/action-stream/machine-action-stream-feed.js';
import {
  createMachineActionStream,
  type MachineActionStream,
} from '../../../inbound/action-stream/machine-action-stream.js';
import {
  createInboxStateStore,
  type InboxStateStore,
} from '../../../infrastructure/inbox/index.js';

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
  seq?: number;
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

function slotKeyOf(row: Row): string {
  return [
    row.chatroomId,
    row.role.trim().toLowerCase(),
    row.workingDir.trim().replace(/[/\\]+$/, ''),
  ].join('|');
}

/**
 * Transport fake at the Convex port. Each query/mutation is matched by the
 * generated API reference so the registry and consumer wiring is exercised.
 * The fake holds the same row list the backend holds, so an acknowledgement
 * updates row status and the acknowledged cursor.
 */
function createBackend(seed: { rows?: Row[]; acknowledgedSeq?: number } = {}) {
  const rows = seed.rows ?? [];
  let acknowledgedSeq = seed.acknowledgedSeq ?? 0;
  const processedEventIds: string[] = [];
  const appliedCursors: number[] = [];
  const afterSeqRequests: number[] = [];
  let listAfterSeqOverride: Row[] | undefined;
  let ackGate: Promise<void> | undefined;
  let onAckStarted: (() => void) | undefined;
  let releaseAckGate: () => void = () => undefined;

  const maxSeq = (): number =>
    rows.reduce((max, candidate) => Math.max(max, candidate.seq ?? 0), 0);

  const latestProcessed = (): Row[] => {
    const bySlot = new Map<string, Row>();
    for (const candidate of [...rows].sort((a, b) => b._creationTime - a._creationTime)) {
      if (candidate.status !== 'processed') continue;
      const key = slotKeyOf(candidate);
      if (!bySlot.has(key)) bySlot.set(key, candidate);
    }
    return [...bySlot.values()];
  };

  const bySeqAsc = (list: readonly Row[]): Row[] =>
    [...list].sort((a, b) => (a.seq ?? -1) - (b.seq ?? -1));

  const streamEntries = (source: readonly Row[]) =>
    bySeqAsc(source)
      .filter((candidate) => candidate.seq !== undefined)
      .map((candidate) => ({
        seq: candidate.seq,
        kind: 'agent_config' as const,
        event: candidate,
      }));

  const backend = {
    query: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      const name = getFunctionName(fn as never);
      if (name === getFunctionName(api.daemon.agentConfigInbox.listLatest))
        return latestProcessed();
      if (name === getFunctionName(api.daemon.agentConfigInbox.listPending)) {
        return bySeqAsc(rows.filter((candidate) => candidate.status === 'pending'));
      }
      if (name === getFunctionName(api.daemon.machineActionStream.getHead)) {
        return { seq: maxSeq(), acknowledgedSeq };
      }
      if (name === getFunctionName(api.daemon.machineActionStream.listAfterSeq)) {
        const afterSeq = Number(args.afterSeq);
        afterSeqRequests.push(afterSeq);
        if (listAfterSeqOverride) {
          const replayed = streamEntries(listAfterSeqOverride);
          return { entries: replayed, hasMore: false };
        }
        const entries = streamEntries(
          rows.filter((candidate) => candidate.seq !== undefined && candidate.seq > afterSeq)
        );
        return { entries, hasMore: false };
      }
      throw new Error(`unexpected query ${name}`);
    }),
    mutation: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      const name = getFunctionName(fn as never);
      if (name === getFunctionName(api.daemon.machineActionStream.acknowledge)) {
        onAckStarted?.();
        if (ackGate) await ackGate;
        const appliedSeq = Number(args.appliedSeq);
        appliedCursors.push(appliedSeq);
        acknowledgedSeq = Math.max(acknowledgedSeq, appliedSeq);
        for (const candidate of rows) {
          if (
            candidate.status === 'pending' &&
            candidate.seq !== undefined &&
            candidate.seq <= appliedSeq
          ) {
            candidate.status = 'processed';
          }
        }
        return { acknowledgedSeq };
      }
      if (name === getFunctionName(api.daemon.agentConfigInbox.markProcessed)) {
        const eventId = String(args.eventId);
        processedEventIds.push(eventId);
        const target = rows.find((candidate) => candidate._id === eventId);
        if (target) target.status = 'processed';
        return { processed: true };
      }
      throw new Error(`unexpected mutation ${name}`);
    }),
  };
  return {
    backend,
    rows,
    processedEventIds,
    appliedCursors,
    afterSeqRequests,
    addRows: (added: Row[]) => {
      rows.push(...added);
    },
    setAcknowledgedSeq: (value: number) => {
      acknowledgedSeq = value;
    },
    /** Forces the next stream reads to return these entries, simulating a replay. */
    setListAfterSeqOverride: (replay: Row[] | undefined) => {
      listAfterSeqOverride = replay;
    },
    /** Holds every cursor acknowledgement in flight and signals when one starts. */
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

function tempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'chatroom-agent-config-'));
  return join(dir, 'inboxes.sqlite');
}

function createTestStore(dbPath = tempDbPath()) {
  return createInboxStateStore(dbPath);
}

interface Session {
  registry: AgentConfigRegistry;
  stream: MachineActionStream;
}

/** Wires the registry and its stream consumer over the same durable store. */
function createSession(
  harness: ReturnType<typeof createBackend>,
  store: InboxStateStore = createTestStore()
): Session {
  const registry = createAgentConfigRegistry({
    sessionId: 'session-1',
    machineId: 'machine-1',
    backend: harness.backend,
    store,
  });
  const stream = createMachineActionStream({
    machineId: 'machine-1',
    gateway: createConvexMachineActionStreamGateway(harness.backend, 'session-1', 'machine-1'),
    store,
    applier: createAgentConfigStreamApplier(registry),
  });
  return { registry, stream };
}

/** Live-watch stub: the test decides when a head notification is delivered. */
function createWatchStub() {
  let push: ((head: { seq: number; acknowledgedSeq: number }) => void) | undefined;
  const wsClient = {
    onUpdate: (
      _query: unknown,
      _args: unknown,
      onData: (head: { seq: number; acknowledgedSeq: number }) => void,
      _onError?: (error: unknown) => void
    ) => {
      push = onData;
      return () => {
        push = undefined;
      };
    },
  };
  const feed = createMachineActionStreamFeed({
    wsClient: wsClient as never,
    sessionId: 'session-1',
    machineId: 'machine-1',
  });
  return {
    feed,
    fire: (head: { seq: number; acknowledgedSeq: number }) => push?.(head),
  };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('AgentConfigRegistry on the machine action stream', () => {
  test('seeds pre-stream processed rows into the applied map and keeps the newest role slot', async () => {
    const harness = createBackend({
      rows: [
        row({
          _id: 'a',
          _creationTime: 100,
          workingDir: '/repo/a',
          model: 'model-a',
          status: 'processed',
        }),
        row({
          _id: 'b',
          _creationTime: 200,
          workingDir: '/repo/b',
          model: 'model-b',
          status: 'processed',
        }),
      ],
    });
    const { registry, stream } = createSession(harness);

    await stream.start();

    expect(registry.get('room-1', 'builder', '/repo/a')).toMatchObject({ model: 'model-a' });
    expect(registry.get('room-1', 'builder', '/repo/b')).toMatchObject({ model: 'model-b' });
    // Role-only reads resolve to the newest seeded directory.
    expect(registry.get('room-1', 'builder')).toMatchObject({ model: 'model-b' });
    // Processed legacy rows are already acknowledged: the seed acks nothing.
    expect(harness.processedEventIds).toEqual([]);
    expect(harness.appliedCursors).toEqual([]);
    expect(registry.state('room-1', 'builder', '/repo/a')).toBe('ready');
    expect(registry.state('room-1', 'builder', '/repo/missing')).toBe('absent');
  });

  test('a legacy pending row is seeded and acknowledged once, then the durable map replaces it', async () => {
    const dbPath = tempDbPath();
    const pendingLegacy = row({
      _id: 'legacy-pending',
      _creationTime: 100,
      workingDir: '/repo/a',
      model: 'legacy-model',
      status: 'pending',
    });
    const first = createBackend({ rows: [pendingLegacy] });
    const firstStore = createTestStore(dbPath);
    const firstSession = createSession(first, firstStore);

    await firstSession.stream.start();

    expect(firstSession.registry.get('room-1', 'builder', '/repo/a')).toMatchObject({
      model: 'legacy-model',
    });
    expect(first.processedEventIds).toEqual(['legacy-pending']);
    firstSession.stream.stop();
    firstStore.close();

    // A restart from the durable map re-seeds nothing and re-acks nothing.
    const second = createBackend({ rows: [pendingLegacy] });
    const secondStore = createTestStore(dbPath);
    const secondSession = createSession(second, secondStore);
    try {
      await secondSession.stream.start();

      expect(secondSession.registry.get('room-1', 'builder', '/repo/a')).toMatchObject({
        model: 'legacy-model',
      });
      expect(second.processedEventIds).toEqual([]);
      expect(secondSession.registry.state('room-1', 'builder', '/repo/a')).toBe('ready');
    } finally {
      secondSession.stream.stop();
      secondStore.close();
    }
  });

  test('applies stream entries in seq order and reports ready when the cursor reaches the head', async () => {
    const harness = createBackend({
      rows: [
        row({ _id: 'p1', _creationTime: 100, seq: 1, workingDir: '/repo/a', model: 'model-a' }),
        row({ _id: 'p2', _creationTime: 200, seq: 2, workingDir: '/repo/b', model: 'model-b' }),
      ],
    });
    const { registry, stream } = createSession(harness);

    await stream.start();

    expect(registry.get('room-1', 'builder', '/repo/a')).toMatchObject({ model: 'model-a' });
    expect(registry.get('room-1', 'builder', '/repo/b')).toMatchObject({ model: 'model-b' });
    expect(registry.get('room-1', 'builder')).toMatchObject({ model: 'model-b' });
    // One cursor acknowledgement for the whole applied prefix.
    expect(harness.appliedCursors).toEqual([2]);
    expect(registry.state('room-1', 'builder', '/repo/a')).toBe('ready');
    expect(registry.state('room-1', 'builder', '/repo/b')).toBe('ready');
    expect(registry.state('room-1', 'builder', '/repo/missing')).toBe('absent');
  });

  test('stream order, not creation time, moves the role-only pointer', async () => {
    const harness = createBackend({
      rows: [
        // The directory write with the later creation time carries the lower seq.
        row({
          _id: 'p1',
          _creationTime: 500,
          seq: 1,
          workingDir: '/repo/b',
          model: 'model-b',
        }),
        row({ _id: 'p2', _creationTime: 100, seq: 2, workingDir: '/repo/a', model: 'model-a' }),
      ],
    });
    const { registry, stream } = createSession(harness);

    await stream.start();

    expect(registry.get('room-1', 'builder', '/repo/a')).toMatchObject({ model: 'model-a' });
    expect(registry.get('room-1', 'builder', '/repo/b')).toMatchObject({ model: 'model-b' });
    expect(registry.get('room-1', 'builder')).toMatchObject({ model: 'model-a' });
  });

  test('a queued event behind an in-flight acknowledgement reports syncing, never absent', async () => {
    const harness = createBackend();
    const { registry, stream } = createSession(harness);
    const watch = createWatchStub();
    await stream.start(watch.feed);

    // Boot sync completes at head zero: an unconfigured slot is known absent.
    expect(registry.state('room-1', 'builder')).toBe('absent');

    let ackStarted!: () => void;
    const ackStartedPromise = new Promise<void>((resolve) => {
      ackStarted = resolve;
    });
    harness.blockAcks(ackStarted);

    const firstRoomEvent = row({
      _id: 'a',
      _creationTime: 100,
      seq: 1,
      workingDir: '/repo/a',
    });
    harness.addRows([firstRoomEvent]);
    watch.fire({ seq: 1, acknowledgedSeq: 0 });
    await ackStartedPromise;

    // The first room's event is applied and persisted; its cursor ack is in flight.
    expect(registry.get('room-1', 'builder', '/repo/a')).toMatchObject({ model: 'model-default' });
    expect(registry.state('room-1', 'builder', '/repo/a')).toBe('ready');

    // A saved config for another room arrives while the chain is busy. Its
    // stream event is queued, but its sync has not run yet.
    const secondRoomEvent = row({
      _id: 'b',
      _creationTime: 200,
      seq: 2,
      chatroomId: 'room-2',
      workingDir: '/repo/b',
    });
    harness.addRows([secondRoomEvent]);
    watch.fire({ seq: 2, acknowledgedSeq: 0 });
    await tick();

    // The slot has a saved config waiting to apply: report `syncing` (a wait),
    // never `absent` (no agent config).
    expect(registry.state('room-2', 'builder', '/repo/b')).toBe('syncing');
    expect(registry.state('room-2', 'builder')).toBe('syncing');

    harness.releaseAcks();
    await tick();
    await tick();

    expect(registry.get('room-2', 'builder', '/repo/b')).toMatchObject({ model: 'model-default' });
    expect(registry.state('room-2', 'builder')).toBe('ready');
    expect(registry.state('room-3', 'builder')).toBe('absent');
    stream.stop();
  });

  test('a duplicate or replayed event at or below the cursor is a no-op', async () => {
    const applied = [
      row({ _id: 'p1', _creationTime: 100, seq: 1, workingDir: '/repo/a', model: 'model-a' }),
      row({ _id: 'p2', _creationTime: 200, seq: 2, workingDir: '/repo/b', model: 'model-b' }),
    ];
    const harness = createBackend({ rows: applied });
    const { registry, stream } = createSession(harness);
    const watch = createWatchStub();
    await stream.start(watch.feed);
    expect(harness.appliedCursors).toEqual([2]);

    // The next read replays the two applied entries plus a new third one.
    const third = row({
      _id: 'p3',
      _creationTime: 300,
      seq: 3,
      workingDir: '/repo/c',
      model: 'model-c',
    });
    const replayed = row({
      _id: 'p1-replay',
      _creationTime: 100,
      seq: 1,
      workingDir: '/repo/a',
      model: 'stale-model',
    });
    harness.addRows([third]);
    harness.setListAfterSeqOverride([replayed, ...applied, third]);

    watch.fire({ seq: 3, acknowledgedSeq: 2 });
    await tick();
    await tick();

    expect(harness.appliedCursors).toEqual([2, 3]);
    expect(harness.afterSeqRequests).toContain(2);
    expect(registry.get('room-1', 'builder', '/repo/a')).toMatchObject({ model: 'model-a' });
    expect(registry.get('room-1', 'builder', '/repo/c')).toMatchObject({ model: 'model-c' });
    stream.stop();
  });

  test('a gap in seq waits and never skips ahead', async () => {
    const harness = createBackend({
      rows: [
        row({ _id: 'p1', _creationTime: 100, seq: 1, workingDir: '/repo/a', model: 'model-a' }),
        row({ _id: 'p3', _creationTime: 300, seq: 3, workingDir: '/repo/c', model: 'model-c' }),
      ],
    });
    const { registry, stream } = createSession(harness);
    const watch = createWatchStub();
    await stream.start(watch.feed);

    // Seq 2 is missing: the prefix stops at 1 and the head keeps the slot syncing.
    expect(harness.appliedCursors).toEqual([1]);
    expect(registry.get('room-1', 'builder', '/repo/a')).toMatchObject({ model: 'model-a' });
    expect(registry.get('room-1', 'builder', '/repo/c')).toBeUndefined();
    expect(registry.state('room-1', 'builder', '/repo/c')).toBe('syncing');
    expect(registry.state('room-1', 'builder', '/repo/missing')).toBe('syncing');

    // The missing position arrives: the gap closes and the whole prefix applies.
    const missing = row({
      _id: 'p2',
      _creationTime: 200,
      seq: 2,
      workingDir: '/repo/b',
      model: 'model-b',
    });
    harness.addRows([missing]);
    watch.fire({ seq: 3, acknowledgedSeq: 1 });
    await tick();
    await tick();

    expect(harness.appliedCursors).toEqual([1, 3]);
    expect(registry.get('room-1', 'builder', '/repo/c')).toMatchObject({ model: 'model-c' });
    expect(registry.state('room-1', 'builder', '/repo/c')).toBe('ready');
    expect(registry.state('room-1', 'builder', '/repo/missing')).toBe('absent');
    stream.stop();
  });

  test('a restart restores the cursor and configurations from inboxes.sqlite without re-acknowledging', async () => {
    const dbPath = tempDbPath();
    const seeded = createBackend({
      rows: [
        row({ _id: 'p1', _creationTime: 100, seq: 1, workingDir: '/repo/a', model: 'model-a' }),
        row({ _id: 'p2', _creationTime: 200, seq: 2, workingDir: '/repo/b', model: 'model-b' }),
      ],
    });
    const firstStore = createTestStore(dbPath);
    const first = createSession(seeded, firstStore);
    await first.stream.start();
    expect(seeded.appliedCursors).toEqual([2]);
    first.stream.stop();
    firstStore.close();

    // A new process reads the cursor and configurations from the same SQLite file.
    const restarted = createBackend({
      rows: [
        row({
          _id: 'p1',
          _creationTime: 100,
          seq: 1,
          workingDir: '/repo/a',
          model: 'model-a',
          status: 'processed',
        }),
        row({
          _id: 'p2',
          _creationTime: 200,
          seq: 2,
          workingDir: '/repo/b',
          model: 'model-b',
          status: 'processed',
        }),
      ],
      acknowledgedSeq: 2,
    });
    const secondStore = createTestStore(dbPath);
    const second = createSession(restarted, secondStore);
    try {
      await second.stream.start();

      expect(second.registry.get('room-1', 'builder', '/repo/a')).toMatchObject({
        model: 'model-a',
      });
      expect(second.registry.get('room-1', 'builder', '/repo/b')).toMatchObject({
        model: 'model-b',
      });
      expect(second.registry.state('room-1', 'builder', '/repo/b')).toBe('ready');
      expect(second.registry.state('room-1', 'builder', '/repo/missing')).toBe('absent');
      // No re-acknowledgement and no re-apply at or below the restored cursor.
      expect(restarted.appliedCursors).toEqual([]);
      expect(restarted.afterSeqRequests).toEqual([2]);
    } finally {
      second.stream.stop();
      secondStore.close();
    }
  });

  test('a failed cursor acknowledgement retries until the backend confirms', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const harness = createBackend({
        rows: [
          row({ _id: 'p1', _creationTime: 100, seq: 1, workingDir: '/repo/a', model: 'model-a' }),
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
          return (await originalMutation?.(fn, args)) as { acknowledgedSeq: number };
        }
      );
      const { registry, stream } = createSession(harness);

      const startPromise = stream.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(registry.get('room-1', 'builder', '/repo/a')).toMatchObject({ model: 'model-a' });
      expect(harness.appliedCursors).toEqual([]);

      await vi.advanceTimersByTimeAsync(1_000);
      await startPromise;

      expect(harness.appliedCursors).toEqual([1]);
      expect(registry.state('room-1', 'builder', '/repo/a')).toBe('ready');
      expect(warnSpy).toHaveBeenCalled();
      stream.stop();
    } finally {
      warnSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  test('a repeat head makes no new acknowledgement', async () => {
    const harness = createBackend();
    const { stream } = createSession(harness);
    const watch = createWatchStub();
    await stream.start(watch.feed);

    const first = row({ _id: 'a', _creationTime: 100, seq: 1, workingDir: '/repo/a' });
    harness.addRows([first]);
    watch.fire({ seq: 1, acknowledgedSeq: 0 });
    await tick();
    await tick();
    expect(harness.appliedCursors).toEqual([1]);

    // The same head arrives again, then the acknowledged head: neither re-acks.
    watch.fire({ seq: 1, acknowledgedSeq: 0 });
    watch.fire({ seq: 1, acknowledgedSeq: 1 });
    await tick();
    await tick();

    expect(harness.appliedCursors).toEqual([1]);
    stream.stop();
  });

  test('a foreign-machine entry advances the cursor but shapes no slot', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const harness = createBackend({
        rows: [
          row({
            _id: 'f1',
            _creationTime: 100,
            seq: 1,
            workingDir: '/repo/a',
            machineId: 'machine-2',
          }),
        ],
      });
      const { registry, stream } = createSession(harness);

      await stream.start();

      expect(harness.appliedCursors).toEqual([1]);
      expect(registry.state('room-1', 'builder', '/repo/a')).toBe('absent');
      expect(registry.get('room-1', 'builder', '/repo/a')).toBeUndefined();
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('stop() detaches the feed, so a later head is not applied', async () => {
    const harness = createBackend();
    const { registry, stream } = createSession(harness);
    const watchers: ((head: { seq: number; acknowledgedSeq: number }) => void)[] = [];
    const unsubscribe = vi.fn();
    const wsClient = {
      onUpdate: (
        _query: unknown,
        _args: unknown,
        onData: (head: { seq: number; acknowledgedSeq: number }) => void
      ) => {
        watchers.push(onData);
        return unsubscribe;
      },
    };
    const feed = createMachineActionStreamFeed({
      wsClient: wsClient as never,
      sessionId: 'session-1',
      machineId: 'machine-1',
    });

    await stream.start(feed);
    const first = row({ _id: 'a', _creationTime: 100, seq: 1, workingDir: '/repo/a' });
    harness.addRows([first]);
    watchers[0]?.({ seq: 1, acknowledgedSeq: 0 });
    await tick();
    await tick();
    expect(registry.get('room-1', 'builder', '/repo/a')).toMatchObject({ model: 'model-default' });
    expect(harness.appliedCursors).toEqual([1]);

    stream.stop();
    expect(unsubscribe).toHaveBeenCalledTimes(1);

    // The stopped watch must not reach the stream consumer.
    const second = row({
      _id: 'b',
      _creationTime: 200,
      seq: 2,
      workingDir: '/repo/b',
      model: 'model-b',
    });
    harness.addRows([second]);
    watchers[0]?.({ seq: 2, acknowledgedSeq: 1 });
    await tick();
    await tick();
    expect(registry.get('room-1', 'builder', '/repo/b')).toBeUndefined();
    expect(harness.appliedCursors).toEqual([1]);
  });

  test('a malformed durable map is dropped and rebuilt from the stream', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const store = createTestStore();
    try {
      // A malformed persisted shape cannot be trusted as an applied map.
      store.save(
        { inboxType: 'agent-config', scopeKey: 'machine-1' },
        {
          appliedSeq: 5,
          configs: { 'room-1:builder:/repo/a': 'not-a-config' },
          latestSlotKeyByRole: {},
        }
      );
      const harness = createBackend({
        rows: [
          row({ _id: 'p1', _creationTime: 100, seq: 1, workingDir: '/repo/a', model: 'model-a' }),
        ],
      });
      const { registry, stream } = createSession(harness, store);

      await stream.start();

      expect(warnSpy).toHaveBeenCalled();
      expect(harness.afterSeqRequests).toEqual([0]);
      expect(registry.get('room-1', 'builder', '/repo/a')).toMatchObject({ model: 'model-a' });
      expect(registry.state('room-1', 'builder', '/repo/a')).toBe('ready');
      expect(harness.appliedCursors).toEqual([1]);
      stream.stop();
    } finally {
      warnSpy.mockRestore();
      store.close();
    }
  });

  test('applies a large stream in seq order with one cursor acknowledgement', async () => {
    const streamRows = Array.from({ length: 40 }, (_, index) =>
      row({
        _id: `p${index}`,
        _creationTime: index + 1,
        seq: index + 1,
        workingDir: `/repo/${index}`,
        status: 'pending',
      })
    );
    const harness = createBackend({ rows: streamRows });
    const { registry, stream } = createSession(harness);

    await stream.start();

    expect(harness.appliedCursors).toEqual([40]);
    expect(harness.rows.every((candidate) => candidate.status === 'processed')).toBe(true);
    expect(registry.state('room-1', 'builder', '/repo/0')).toBe('ready');
    expect(registry.state('room-1', 'builder', '/repo/39')).toBe('ready');
    expect(registry.state('room-1', 'builder', '/repo/missing')).toBe('absent');
  });
});
