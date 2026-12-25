import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test, vi } from 'vitest';

import { createMachineActionStream } from './sync-machine-action-stream.js';
import type { MachineActionApplier } from '../../../domain/entities/machine-action-stream-ports.js';
import type {
  MachineActionStreamEntryLike,
  MachineActionStreamHead,
  MachineSyncCursor,
  MachineSyncPosition,
} from '../../../domain/entities/machine-action-stream.js';
import { createInboxStateStore } from '../../../infrastructure/repository/inbox-state/index.js';
import { createNodeMachineActionRuntime } from '../../adapters/node-machine-action-runtime.js';
import type {
  MachineActionStreamFeedPort,
  MachineActionStreamGateway,
  MachineSyncCursorStore,
} from '../entities/ports.js';

/** One test entry kind; a second kind proves the shared cursor orders every kind. */
type TestEntry = { seq: number; kind: 'fake_a' | 'fake_b'; tag: string };

const STREAM_A = 'stream-a';
const STREAM_B = 'stream-b';

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function entry(seq: number, kind: TestEntry['kind'] = 'fake_a', tag = `tag-${seq}`): TestEntry {
  return { seq, kind, tag };
}

function maxSeq(entries: readonly TestEntry[]): number {
  return entries.reduce((max, candidate) => Math.max(max, candidate.seq), 0);
}

/** Fake backend port: owns the head identity, the entries, and the acknowledged cursor. */
function createGateway(initial: { entries?: TestEntry[]; head?: MachineActionStreamHead } = {}) {
  const entries: TestEntry[] = [...(initial.entries ?? [])];
  let head: MachineActionStreamHead = initial.head ?? {
    streamId: STREAM_A,
    seq: maxSeq(entries),
    acknowledgedSeq: 0,
  };
  let listOverride: TestEntry[] | undefined;
  let ackGate: Promise<void> | undefined;
  let releaseAckGate: () => void = () => undefined;
  let onAckStarted: (() => void) | undefined;
  let ackStreamIdOverride: string | null | undefined;
  const acks: number[] = [];
  const ackStreamIds: (string | null)[] = [];
  const listRequests: { afterSeq: number; limit: number }[] = [];
  let getHeadCalls = 0;

  const gateway: MachineActionStreamGateway<TestEntry> = {
    getHead: async () => {
      getHeadCalls += 1;
      return { ...head };
    },
    listAfterSeq: async (afterSeq, limit) => {
      listRequests.push({ afterSeq, limit });
      if (listOverride !== undefined) {
        const replayed = [...listOverride].sort((a, b) => a.seq - b.seq);
        return {
          streamId: head.streamId,
          entries: replayed.slice(0, limit),
          hasMore: replayed.length > limit,
        };
      }
      const after = entries
        .filter((candidate) => candidate.seq > afterSeq)
        .sort((a, b) => a.seq - b.seq);
      return {
        streamId: head.streamId,
        entries: after.slice(0, limit),
        hasMore: after.length > limit,
      };
    },
    acknowledge: async (streamId, appliedSeq) => {
      onAckStarted?.();
      if (ackGate) await ackGate;
      ackStreamIds.push(streamId);
      acks.push(appliedSeq);
      if (ackStreamIdOverride !== undefined) {
        // Backend identity changed: change nothing and return the current identity.
        const response = { streamId: ackStreamIdOverride, acknowledgedSeq: head.acknowledgedSeq };
        ackStreamIdOverride = undefined;
        return response;
      }
      if (streamId !== head.streamId) {
        return { streamId: head.streamId, acknowledgedSeq: head.acknowledgedSeq };
      }
      head = { ...head, acknowledgedSeq: Math.max(head.acknowledgedSeq, appliedSeq) };
      return { streamId: head.streamId, acknowledgedSeq: head.acknowledgedSeq };
    },
  };

  return {
    gateway,
    entries,
    acks,
    ackStreamIds,
    listRequests,
    getHeadCalls: () => getHeadCalls,
    head: () => ({ ...head }),
    setHead(next: MachineActionStreamHead) {
      head = next;
    },
    raiseHead(seq: number) {
      head = { ...head, seq: Math.max(head.seq, seq) };
    },
    setStreamId(streamId: string | null) {
      head = { ...head, streamId };
    },
    addEntries(...added: TestEntry[]) {
      entries.push(...added);
    },
    /** Forces the next list reads to return these entries, simulating a replay. */
    setListOverride(replay: TestEntry[] | undefined) {
      listOverride = replay;
    },
    /** Makes the next acknowledgement response report another stream identity. */
    respondAckWithStream(streamId: string | null) {
      ackStreamIdOverride = streamId;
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

/** In-memory durable cursor store that records save order. */
function createMemoryStore(initial?: MachineSyncCursor, ops: string[] = []) {
  let cursor: MachineSyncCursor | undefined = initial;
  const store: MachineSyncCursorStore = {
    get: () => (cursor === undefined ? null : { state: cursor }),
    save: (_key, state) => {
      cursor = state;
      ops.push(`save:${state.appliedSeq}`);
    },
  };
  return { store, ops, current: () => cursor };
}

interface RecordedApplier extends MachineActionApplier<TestEntry> {
  readonly applied: number[];
  readonly appliedTags: string[];
  readonly positions: MachineSyncPosition[];
  resets(): number;
}

function createApplier(ops: string[] = []): RecordedApplier {
  const applied: number[] = [];
  const appliedTags: string[] = [];
  const positions: MachineSyncPosition[] = [];
  let resetCount = 0;
  return {
    applied,
    appliedTags,
    positions,
    resets: () => resetCount,
    reset: () => {
      resetCount += 1;
      ops.push('reset');
    },
    apply: async (candidate) => {
      ops.push(`apply:${candidate.seq}`);
      applied.push(candidate.seq);
      appliedTags.push(candidate.tag);
    },
    updateSyncPosition: (position) => {
      positions.push(position);
    },
  };
}

function createFeedStub() {
  let listener: ((head: MachineActionStreamHead) => void) | undefined;
  let unsubscribes = 0;
  const feed: MachineActionStreamFeedPort = {
    subscribe: (next) => {
      listener = next;
      return () => {
        unsubscribes += 1;
        listener = undefined;
      };
    },
  };
  return {
    feed,
    fire: (head: MachineActionStreamHead) => listener?.(head),
    unsubscribes: () => unsubscribes,
  };
}

function tempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'chatroom-machine-action-stream-'));
  return join(dir, 'inboxes.sqlite');
}

function streamFor(
  harness: ReturnType<typeof createGateway>,
  store: MachineSyncCursorStore,
  applier: MachineActionApplier<TestEntry>,
  pageSize?: number
) {
  return createMachineActionStream({
    machineId: 'machine-1',
    runtime: createNodeMachineActionRuntime(),
    gateway: harness.gateway,
    store,
    applier,
    pageSize,
  });
}

describe('createMachineActionStream', () => {
  test('applies entries in seq order, persists each cursor before the next apply, then acknowledges', async () => {
    const ops: string[] = [];
    const harness = createGateway({ entries: [entry(1), entry(2), entry(3)] });
    const memory = createMemoryStore(undefined, ops);
    const applier = createApplier(ops);
    const stream = streamFor(harness, memory.store, applier);

    await stream.start();

    expect(applier.applied).toEqual([1, 2, 3]);
    // A fresh machine binds the observed stream identity at cursor zero, then
    // service state persists through the applier, the cursor persists after it,
    // and the acknowledgement runs only after the full prefix is durable.
    expect(memory.ops).toEqual([
      'reset',
      'save:0',
      'apply:1',
      'save:1',
      'apply:2',
      'save:2',
      'apply:3',
      'save:3',
    ]);
    expect(harness.acks).toEqual([3]);
    expect(harness.ackStreamIds).toEqual([STREAM_A]);
    expect(memory.current()).toEqual({ streamId: STREAM_A, appliedSeq: 3 });
    expect(stream.appliedSeq()).toBe(3);
    expect(applier.positions.at(-1)).toEqual({ appliedSeq: 3, headSeq: 3 });
  });

  test('a gap in seq waits and never skips ahead; closing the gap applies the whole prefix', async () => {
    const harness = createGateway({ entries: [entry(1), entry(3)] });
    const memory = createMemoryStore();
    const applier = createApplier();
    const feed = createFeedStub();
    const stream = streamFor(harness, memory.store, applier);

    await stream.start(feed.feed);

    expect(applier.applied).toEqual([1]);
    expect(harness.acks).toEqual([1]);
    expect(applier.positions.at(-1)).toEqual({ appliedSeq: 1, headSeq: 3 });

    // The missing position arrives: the gap closes and the whole prefix applies.
    harness.entries.push(entry(2));
    harness.raiseHead(3);
    feed.fire({ streamId: STREAM_A, seq: 3, acknowledgedSeq: 1 });
    await tick();
    await tick();

    expect(applier.applied).toEqual([1, 2, 3]);
    expect(harness.acks).toEqual([1, 3]);
    expect(stream.appliedSeq()).toBe(3);
    expect(applier.positions.at(-1)).toEqual({ appliedSeq: 3, headSeq: 3 });
    stream.stop();
  });

  test('a duplicate or replayed entry at or below the cursor is a no-op', async () => {
    const harness = createGateway({ entries: [entry(1), entry(2)] });
    const memory = createMemoryStore();
    const applier = createApplier();
    const feed = createFeedStub();
    const stream = streamFor(harness, memory.store, applier);
    await stream.start(feed.feed);
    expect(applier.applied).toEqual([1, 2]);
    expect(harness.acks).toEqual([2]);

    // A replay returns the applied entries again plus a new third one.
    harness.addEntries(entry(3));
    harness.setListOverride([entry(1, 'fake_b', 'replay'), entry(2), entry(3)]);
    harness.raiseHead(3);
    feed.fire({ streamId: STREAM_A, seq: 3, acknowledgedSeq: 2 });
    await tick();
    await tick();

    expect(applier.applied).toEqual([1, 2, 3]);
    expect(harness.acks).toEqual([2, 3]);
    expect(stream.appliedSeq()).toBe(3);
    stream.stop();
  });

  test('a restart from SQLite resumes at the cursor with no duplicate apply or re-acknowledge', async () => {
    const dbPath = tempDbPath();
    const first = createGateway({ entries: [entry(1), entry(2)] });
    const firstStore = createInboxStateStore(dbPath);
    const firstApplier = createApplier();
    const firstStream = streamFor(first, firstStore, firstApplier);
    await firstStream.start();
    expect(firstApplier.applied).toEqual([1, 2]);
    expect(first.acks).toEqual([2]);
    firstStream.stop();
    firstStore.close();

    // A new process reads the bound cursor back from SQLite and finds the stream at the head.
    const restarted = createGateway({
      entries: [entry(1), entry(2)],
      head: { streamId: STREAM_A, seq: 2, acknowledgedSeq: 2 },
    });
    const restartedStore = createInboxStateStore(dbPath);
    const restartedApplier = createApplier();
    const restartedStream = streamFor(restarted, restartedStore, restartedApplier);
    try {
      await restartedStream.start();

      expect(restartedApplier.applied).toEqual([]);
      expect(restartedApplier.resets()).toBe(0);
      expect(restarted.acks).toEqual([]);
      expect(restarted.listRequests).toEqual([{ afterSeq: 2, limit: 100 }]);
      expect(restartedStream.appliedSeq()).toBe(2);
    } finally {
      restartedStream.stop();
      restartedStore.close();
    }
  });

  test('a restart with a cursor ahead of the acknowledged position re-acknowledges once', async () => {
    const harness = createGateway({
      entries: [entry(1), entry(2)],
      head: { streamId: STREAM_A, seq: 2, acknowledgedSeq: 1 },
    });
    const memory = createMemoryStore({ streamId: STREAM_A, appliedSeq: 2 });
    const applier = createApplier();
    const stream = streamFor(harness, memory.store, applier);

    await stream.start();

    expect(applier.applied).toEqual([]);
    expect(harness.acks).toEqual([2]);
    expect(harness.ackStreamIds).toEqual([STREAM_A]);
    stream.stop();
  });

  test('a failed acknowledgement retries until the backend confirms', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const harness = createGateway({ entries: [entry(1)] });
      const originalAck = harness.gateway.acknowledge;
      let failedOnce = false;
      harness.gateway.acknowledge = async (streamId, appliedSeq) => {
        if (!failedOnce) {
          failedOnce = true;
          throw new Error('network blip');
        }
        return originalAck(streamId, appliedSeq);
      };
      const memory = createMemoryStore();
      const applier = createApplier();
      const stream = streamFor(harness, memory.store, applier);

      const startPromise = stream.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(applier.applied).toEqual([1]);
      expect(harness.acks).toEqual([]);

      await vi.advanceTimersByTimeAsync(1_000);
      await startPromise;

      expect(harness.acks).toEqual([1]);
      expect(warnSpy).toHaveBeenCalled();
      stream.stop();
    } finally {
      warnSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  test('a fake second kind dispatches through the one cursor in seq order', async () => {
    const harness = createGateway({
      entries: [entry(1, 'fake_a', 'first'), entry(2, 'fake_b', 'second')],
    });
    const memory = createMemoryStore();
    const dispatched: string[] = [];
    const stream = createMachineActionStream<TestEntry>({
      machineId: 'machine-1',
      runtime: createNodeMachineActionRuntime(),
      gateway: harness.gateway,
      store: memory.store,
      applier: {
        reset: () => undefined,
        apply: async (candidate) => {
          dispatched.push(`${candidate.kind}:${candidate.tag}`);
        },
      },
    });

    await stream.start();

    expect(dispatched).toEqual(['fake_a:first', 'fake_b:second']);
    expect(harness.acks).toEqual([2]);
    expect(memory.current()).toEqual({ streamId: STREAM_A, appliedSeq: 2 });
  });

  test('a gap in the second kind blocks the first kind: per-kind cursors are impossible', async () => {
    const harness = createGateway({ entries: [entry(1, 'fake_a'), entry(3, 'fake_a')] });
    const memory = createMemoryStore();
    const dispatched: string[] = [];
    const feed = createFeedStub();
    const stream = createMachineActionStream<TestEntry>({
      machineId: 'machine-1',
      runtime: createNodeMachineActionRuntime(),
      gateway: harness.gateway,
      store: memory.store,
      applier: {
        reset: () => undefined,
        apply: async (candidate) => {
          dispatched.push(`${candidate.kind}:${candidate.seq}`);
        },
      },
    });

    await stream.start(feed.feed);
    // Seq 2 belongs to the second kind and is still missing: seq 3 must wait.
    expect(dispatched).toEqual(['fake_a:1']);
    expect(harness.acks).toEqual([1]);

    harness.entries.push(entry(2, 'fake_b'));
    harness.raiseHead(3);
    feed.fire({ streamId: STREAM_A, seq: 3, acknowledgedSeq: 1 });
    await tick();
    await tick();

    expect(dispatched).toEqual(['fake_a:1', 'fake_b:2', 'fake_a:3']);
    expect(harness.acks).toEqual([1, 3]);
    stream.stop();
  });

  test('a queued head behind an in-flight acknowledgement reports the new position at once', async () => {
    const harness = createGateway();
    const memory = createMemoryStore();
    const applier = createApplier();
    const feed = createFeedStub();
    const stream = streamFor(harness, memory.store, applier);
    await stream.start(feed.feed);
    // Boot at head zero reports cursor and head both at zero.
    expect(applier.positions.at(-1)).toEqual({ appliedSeq: 0, headSeq: 0 });

    let ackStarted!: () => void;
    const ackStartedPromise = new Promise<void>((resolve) => {
      ackStarted = resolve;
    });
    harness.blockAcks(ackStarted);

    harness.addEntries(entry(1));
    harness.raiseHead(1);
    feed.fire({ streamId: STREAM_A, seq: 1, acknowledgedSeq: 0 });
    await ackStartedPromise;

    // Seq 1 is applied and persisted; its cursor acknowledgement is in flight.
    expect(applier.applied).toEqual([1]);
    expect(applier.positions.at(-1)).toEqual({ appliedSeq: 1, headSeq: 1 });

    // A head at seq 2 arrives while the chain is busy: report syncing at once.
    harness.addEntries(entry(2));
    harness.raiseHead(2);
    feed.fire({ streamId: STREAM_A, seq: 2, acknowledgedSeq: 0 });
    expect(applier.positions.at(-1)).toEqual({ appliedSeq: 1, headSeq: 2 });

    harness.releaseAcks();
    await tick();
    await tick();

    expect(applier.applied).toEqual([1, 2]);
    expect(applier.positions.at(-1)).toEqual({ appliedSeq: 2, headSeq: 2 });
    stream.stop();
  });

  test('a repeated head notification makes no new acknowledgement', async () => {
    const harness = createGateway();
    const memory = createMemoryStore();
    const applier = createApplier();
    const feed = createFeedStub();
    const stream = streamFor(harness, memory.store, applier);
    await stream.start(feed.feed);

    harness.addEntries(entry(1));
    harness.raiseHead(1);
    feed.fire({ streamId: STREAM_A, seq: 1, acknowledgedSeq: 0 });
    await tick();
    await tick();
    expect(harness.acks).toEqual([1]);

    // The same head arrives again: the cursor already reached it.
    feed.fire({ streamId: STREAM_A, seq: 1, acknowledgedSeq: 1 });
    await tick();
    await tick();

    expect(harness.acks).toEqual([1]);
    stream.stop();
  });

  test('stop detaches the feed, so a later head is not applied', async () => {
    const harness = createGateway();
    const memory = createMemoryStore();
    const applier = createApplier();
    const feed = createFeedStub();
    const stream = streamFor(harness, memory.store, applier);
    await stream.start(feed.feed);

    harness.addEntries(entry(1));
    harness.raiseHead(1);
    feed.fire({ streamId: STREAM_A, seq: 1, acknowledgedSeq: 0 });
    await tick();
    await tick();
    expect(applier.applied).toEqual([1]);

    stream.stop();
    expect(feed.unsubscribes()).toBe(1);

    harness.addEntries(entry(2));
    harness.raiseHead(2);
    feed.fire({ streamId: STREAM_A, seq: 2, acknowledgedSeq: 1 });
    await tick();
    await tick();
    expect(applier.applied).toEqual([1]);
    expect(harness.acks).toEqual([1]);
  });

  test('pages through a stream larger than one page with one cursor acknowledgement', async () => {
    const entries = Array.from({ length: 5 }, (_, index) => entry(index + 1));
    const harness = createGateway({ entries });
    const memory = createMemoryStore();
    const applier = createApplier();
    const stream = streamFor(harness, memory.store, applier, 2);

    await stream.start();

    expect(applier.applied).toEqual([1, 2, 3, 4, 5]);
    expect(harness.acks).toEqual([5]);
    expect(harness.listRequests.map((request) => request.afterSeq)).toEqual([0, 2, 4]);
    stream.stop();
  });
});

describe('machine action stream incarnation', () => {
  test('a different stream identity resets the applier and replays the new stream from zero', async () => {
    // Entries 1 and 2 of the new stream use the same seq values as the old one.
    const harness = createGateway({
      entries: [entry(1), entry(2)],
      head: { streamId: STREAM_B, seq: 2, acknowledgedSeq: 0 },
    });
    const memory = createMemoryStore({ streamId: STREAM_A, appliedSeq: 2 });
    const applier = createApplier();
    const stream = streamFor(harness, memory.store, applier);

    await stream.start();

    expect(applier.resets()).toBe(1);
    expect(applier.applied).toEqual([1, 2]);
    expect(harness.acks).toEqual([2]);
    expect(harness.ackStreamIds).toEqual([STREAM_B]);
    expect(memory.current()).toEqual({ streamId: STREAM_B, appliedSeq: 2 });
    // Reads see syncing after the reset, before replay reaches the new head.
    expect(applier.positions).toContainEqual({ appliedSeq: 0, headSeq: undefined });
    expect(applier.positions.at(-1)).toEqual({ appliedSeq: 2, headSeq: 2 });
    stream.stop();
  });

  test('a new stream at or past the old cursor applies entries 1 through N', async () => {
    // Numeric-only guard would compare head.seq (5) against appliedSeq (5) and skip replay.
    const harness = createGateway({
      entries: [entry(1), entry(2), entry(3), entry(4), entry(5)],
      head: { streamId: STREAM_B, seq: 5, acknowledgedSeq: 0 },
    });
    const memory = createMemoryStore({ streamId: STREAM_A, appliedSeq: 5 });
    const applier = createApplier();
    const stream = streamFor(harness, memory.store, applier);

    await stream.start();

    expect(applier.resets()).toBe(1);
    expect(applier.applied).toEqual([1, 2, 3, 4, 5]);
    expect(harness.acks).toEqual([5]);
    expect(harness.ackStreamIds).toEqual([STREAM_B]);
    expect(memory.current()).toEqual({ streamId: STREAM_B, appliedSeq: 5 });
    stream.stop();
  });

  test('a same-identity rewind resets the applier and replays', async () => {
    const harness = createGateway({
      entries: [entry(1), entry(2)],
      head: { streamId: STREAM_A, seq: 2, acknowledgedSeq: 0 },
    });
    const memory = createMemoryStore({ streamId: STREAM_A, appliedSeq: 5 });
    const applier = createApplier();
    const stream = streamFor(harness, memory.store, applier);

    await stream.start();

    expect(applier.resets()).toBe(1);
    expect(applier.applied).toEqual([1, 2]);
    expect(harness.acks).toEqual([2]);
    expect(memory.current()).toEqual({ streamId: STREAM_A, appliedSeq: 2 });
    stream.stop();
  });

  test('reset to an empty stream clears the prefix and reports the empty bound head', async () => {
    const harness = createGateway({
      entries: [],
      head: { streamId: null, seq: 0, acknowledgedSeq: 0 },
    });
    const memory = createMemoryStore({ streamId: STREAM_A, appliedSeq: 2 });
    const applier = createApplier();
    const stream = streamFor(harness, memory.store, applier);

    await stream.start();

    expect(applier.resets()).toBe(1);
    expect(applier.applied).toEqual([]);
    expect(harness.acks).toEqual([]);
    expect(memory.current()).toEqual({ streamId: null, appliedSeq: 0 });
    expect(applier.positions).toContainEqual({ appliedSeq: 0, headSeq: undefined });
    expect(applier.positions.at(-1)).toEqual({ appliedSeq: 0, headSeq: 0 });
    stream.stop();
  });

  test('an unbound legacy cursor record resets the applier and replays', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const saves: MachineSyncCursor[] = [];
      const legacyStore: MachineSyncCursorStore = {
        get: () => ({ state: { appliedSeq: 5 } }),
        save: (_key, state) => {
          saves.push(state);
        },
      };
      const harness = createGateway({
        entries: [entry(1), entry(2)],
        head: { streamId: STREAM_A, seq: 2, acknowledgedSeq: 0 },
      });
      const applier = createApplier();
      const stream = streamFor(harness, legacyStore, applier);

      await stream.start();

      expect(warnSpy).toHaveBeenCalled();
      expect(applier.resets()).toBe(1);
      expect(applier.applied).toEqual([1, 2]);
      expect(saves).toEqual([
        { streamId: STREAM_A, appliedSeq: 0 },
        { streamId: STREAM_A, appliedSeq: 1 },
        { streamId: STREAM_A, appliedSeq: 2 },
      ]);
      stream.stop();
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('a malformed durable cursor resets the applier and replays the stream', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const memoryOps: string[] = [];
    const brokenStore: MachineSyncCursorStore = {
      get: () => ({ state: { appliedSeq: 'not-a-number' } }),
      save: (_key, state) => {
        memoryOps.push(`save:${state.appliedSeq}`);
      },
    };
    try {
      const harness = createGateway({ entries: [entry(1), entry(2)] });
      const applier = createApplier();
      const stream = streamFor(harness, brokenStore, applier);

      await stream.start();

      expect(warnSpy).toHaveBeenCalled();
      expect(applier.resets()).toBe(1);
      expect(applier.applied).toEqual([1, 2]);
      expect(memoryOps).toEqual(['save:0', 'save:1', 'save:2']);
      expect(harness.listRequests[0]).toEqual({ afterSeq: 0, limit: 100 });
      stream.stop();
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('a page from another stream resets before applying any of its entries', async () => {
    const harness = createGateway({
      entries: [entry(1, 'fake_a', 'fresh')],
      head: { streamId: STREAM_A, seq: 0, acknowledgedSeq: 0 },
    });
    const memory = createMemoryStore({ streamId: STREAM_A, appliedSeq: 0 });
    const applier = createApplier();
    const originalList = harness.gateway.listAfterSeq;
    let listCalls = 0;
    harness.gateway.listAfterSeq = async (afterSeq, limit) => {
      listCalls += 1;
      if (listCalls === 1) {
        // The backend stream was replaced between getHead and listAfterSeq.
        harness.setStreamId(STREAM_B);
        harness.raiseHead(1);
        return {
          streamId: STREAM_B,
          entries: [entry(1, 'fake_a', 'stale')],
          hasMore: false,
        };
      }
      return originalList(afterSeq, limit);
    };
    const stream = streamFor(harness, memory.store, applier);

    await stream.start();

    expect(applier.resets()).toBe(1);
    expect(applier.appliedTags).toEqual(['fresh']);
    expect(harness.getHeadCalls()).toBe(2);
    expect(harness.acks).toEqual([1]);
    expect(harness.ackStreamIds).toEqual([STREAM_B]);
    expect(memory.current()).toEqual({ streamId: STREAM_B, appliedSeq: 1 });
    stream.stop();
  });

  test('an acknowledgement response with another identity records no progress and resets on the next sync', async () => {
    const harness = createGateway({
      entries: [entry(1), entry(2)],
      head: { streamId: STREAM_A, seq: 2, acknowledgedSeq: 0 },
    });
    const memory = createMemoryStore({ streamId: STREAM_A, appliedSeq: 2 });
    const applier = createApplier();
    const feed = createFeedStub();
    const stream = streamFor(harness, memory.store, applier);
    // The stream was replaced after the entries applied: the ack returns stream-b.
    harness.respondAckWithStream(STREAM_B);
    await stream.start(feed.feed);

    // No replay and no reset happened during the first sync.
    expect(applier.resets()).toBe(0);
    expect(applier.applied).toEqual([]);
    expect(harness.ackStreamIds).toEqual([STREAM_A]);

    // The next sync sees the new identity and resets instead of carrying progress.
    harness.setStreamId(STREAM_B);
    harness.setHead({ streamId: STREAM_B, seq: 2, acknowledgedSeq: 0 });
    feed.fire({ streamId: STREAM_B, seq: 2, acknowledgedSeq: 0 });
    await tick();
    await tick();

    expect(applier.resets()).toBe(1);
    expect(applier.applied).toEqual([1, 2]);
    expect(harness.ackStreamIds).toEqual([STREAM_A, STREAM_B]);
    expect(memory.current()).toEqual({ streamId: STREAM_B, appliedSeq: 2 });
    stream.stop();
  });

  test('reset rebases knownHeadSeq and acknowledgedSeq from the observed head', async () => {
    const harness = createGateway({
      entries: [entry(1), entry(2)],
      head: { streamId: STREAM_B, seq: 2, acknowledgedSeq: 1 },
    });
    const memory = createMemoryStore({ streamId: STREAM_A, appliedSeq: 5 });
    const applier = createApplier();
    const stream = streamFor(harness, memory.store, applier);

    await stream.start();

    // The old head maximum (5) is not carried into the rebound stream.
    expect(applier.positions.some((position) => position.headSeq === 5)).toBe(false);
    expect(applier.positions).toContainEqual({ appliedSeq: 0, headSeq: 2 });
    expect(applier.positions.at(-1)).toEqual({ appliedSeq: 2, headSeq: 2 });
    // The old acknowledged maximum (5) is not carried: the cursor re-acknowledges.
    expect(harness.acks).toEqual([2]);
    expect(memory.current()).toEqual({ streamId: STREAM_B, appliedSeq: 2 });
    stream.stop();
  });

  test('a reset failure holds the sync without apply or ack until a retry succeeds after 1 s', async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const harness = createGateway({
        entries: [entry(1), entry(2)],
        head: { streamId: STREAM_B, seq: 2, acknowledgedSeq: 0 },
      });
      const memory = createMemoryStore({ streamId: STREAM_A, appliedSeq: 2 });
      const applier = createApplier();
      let resetAttempts = 0;
      applier.reset = () => {
        resetAttempts += 1;
        if (resetAttempts === 1) throw new Error('cannot reset');
      };
      const stream = streamFor(harness, memory.store, applier);

      await stream.start();

      expect(applier.applied).toEqual([]);
      expect(harness.acks).toEqual([]);
      expect(harness.listRequests).toEqual([]);
      // The durable cursor stays untouched, and reads report syncing.
      expect(memory.current()).toEqual({ streamId: STREAM_A, appliedSeq: 2 });
      expect(applier.positions.at(-1)).toEqual({ appliedSeq: 0, headSeq: undefined });
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('sync failed at seq 1 (attempt 1); retrying in 1000ms:'),
        expect.any(Error)
      );

      await vi.advanceTimersByTimeAsync(1_000);

      expect(resetAttempts).toBe(2);
      expect(applier.applied).toEqual([1, 2]);
      expect(harness.acks).toEqual([2]);
      expect(memory.current()).toEqual({ streamId: STREAM_B, appliedSeq: 2 });
      stream.stop();
    } finally {
      errorSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  test('a null stream identity with entries stops the sync without apply or acknowledgement', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const harness = createGateway({
        entries: [],
        head: { streamId: null, seq: 0, acknowledgedSeq: 0 },
      });
      harness.setListOverride([entry(1)]);
      const memory = createMemoryStore({ streamId: null, appliedSeq: 0 });
      const applier = createApplier();
      const stream = streamFor(harness, memory.store, applier);

      await stream.start();

      expect(warnSpy).toHaveBeenCalled();
      expect(applier.applied).toEqual([]);
      expect(harness.acks).toEqual([]);
      expect(memory.current()).toEqual({ streamId: null, appliedSeq: 0 });
      stream.stop();
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('a head for another stream must not raise the reported position before the reset', async () => {
    const harness = createGateway({
      entries: [entry(1), entry(2)],
      head: { streamId: STREAM_A, seq: 2, acknowledgedSeq: 2 },
    });
    const memory = createMemoryStore({ streamId: STREAM_A, appliedSeq: 2 });
    const applier = createApplier();
    const feed = createFeedStub();
    const stream = streamFor(harness, memory.store, applier);
    await stream.start(feed.feed);
    const positionsBefore = applier.positions.length;
    let ackStarted!: () => void;
    const ackStartedPromise = new Promise<void>((resolve) => {
      ackStarted = resolve;
    });
    harness.blockAcks(ackStarted);

    // A newer head for the same bound stream applies and holds its ack in flight.
    harness.addEntries(entry(3));
    harness.raiseHead(3);
    feed.fire({ streamId: STREAM_A, seq: 3, acknowledgedSeq: 2 });
    await ackStartedPromise;
    expect(applier.applied).toEqual([3]);

    // The backend is replaced while the ack is in flight. The new head must not
    // raise the old position; the queued sync resets instead.
    harness.setStreamId(STREAM_B);
    harness.setHead({ streamId: STREAM_B, seq: 1, acknowledgedSeq: 0 });
    harness.setListOverride([entry(1, 'fake_a', 'new-stream')]);
    feed.fire({ streamId: STREAM_B, seq: 1, acknowledgedSeq: 0 });
    expect(
      applier.positions
        .slice(positionsBefore)
        .some((position) => position.headSeq === 1 && position.appliedSeq === 3)
    ).toBe(false);

    harness.releaseAcks();
    await tick();
    await tick();

    expect(applier.resets()).toBe(1);
    expect(applier.appliedTags.at(-1)).toBe('new-stream');
    expect(memory.current()).toEqual({ streamId: STREAM_B, appliedSeq: 1 });
    stream.stop();
  });
});

describe('machine action stream sync retry', () => {
  test('a thrown apply holds the cursor, applies no later entry, and retries after 1 s', async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const harness = createGateway({ entries: [entry(1), entry(2), entry(3)] });
      const memory = createMemoryStore();
      const applier = createApplier();
      const attempts: number[] = [];
      const realApply = applier.apply;
      let failSeq2 = true;
      applier.apply = async (candidate) => {
        attempts.push(candidate.seq);
        if (candidate.seq === 2 && failSeq2) {
          failSeq2 = false;
          throw new Error('handler not wired');
        }
        await realApply(candidate);
      };
      const stream = streamFor(harness, memory.store, applier);

      await stream.start();

      expect(attempts).toEqual([1, 2]);
      expect(applier.applied).toEqual([1]);
      expect(stream.appliedSeq()).toBe(1);
      expect(memory.current()).toEqual({ streamId: STREAM_A, appliedSeq: 1 });
      expect(harness.acks).toEqual([]);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('sync failed at seq 2 (attempt 1); retrying in 1000ms:'),
        expect.any(Error)
      );

      await vi.advanceTimersByTimeAsync(1_000);

      expect(attempts).toEqual([1, 2, 2, 3]);
      expect(applier.applied).toEqual([1, 2, 3]);
      expect(stream.appliedSeq()).toBe(3);
      expect(memory.current()).toEqual({ streamId: STREAM_A, appliedSeq: 3 });
      expect(harness.acks).toEqual([3]);
      stream.stop();
    } finally {
      errorSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  test('repeated apply failures double the retry delay to a 60 s cap without skipping', async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const harness = createGateway({ entries: [entry(1), entry(2)] });
      const memory = createMemoryStore();
      const applier = createApplier();
      let attempts = 0;
      applier.apply = async () => {
        attempts += 1;
        throw new Error('persistent failure');
      };
      const stream = streamFor(harness, memory.store, applier);

      await stream.start();
      expect(attempts).toBe(1);
      expect(stream.appliedSeq()).toBe(0);

      const retryDelays = [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000];
      let expectedAttempts = 1;
      for (const delay of retryDelays) {
        await vi.advanceTimersByTimeAsync(delay - 1);
        expect(attempts).toBe(expectedAttempts);
        await vi.advanceTimersByTimeAsync(1);
        expectedAttempts += 1;
        expect(attempts).toBe(expectedAttempts);
      }

      expect(applier.applied).toEqual([]);
      expect(harness.acks).toEqual([]);
      expect(memory.current()).toEqual({ streamId: STREAM_A, appliedSeq: 0 });
      expect(errorSpy).toHaveBeenCalledTimes(9);
      expect(errorSpy).toHaveBeenLastCalledWith(
        expect.stringContaining('sync failed at seq 1 (attempt 9); retrying in 60000ms:'),
        expect.any(Error)
      );
      stream.stop();
    } finally {
      errorSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  test('a head notification retries the held entry immediately and clears the pending timer', async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const harness = createGateway({ entries: [entry(1)] });
      const memory = createMemoryStore();
      const applier = createApplier();
      const realApply = applier.apply;
      let failSeq2 = true;
      applier.apply = async (candidate) => {
        if (candidate.seq === 2 && failSeq2) {
          failSeq2 = false;
          throw new Error('handler threw');
        }
        await realApply(candidate);
      };
      const feed = createFeedStub();
      const stream = streamFor(harness, memory.store, applier);

      await stream.start(feed.feed);
      expect(applier.applied).toEqual([1]);
      expect(harness.acks).toEqual([1]);

      // A new entry arrives and its first apply fails: the retry timer starts.
      harness.addEntries(entry(2));
      harness.raiseHead(2);
      feed.fire({ streamId: STREAM_A, seq: 2, acknowledgedSeq: 1 });
      await vi.advanceTimersByTimeAsync(0);
      expect(applier.applied).toEqual([1]);
      expect(harness.acks).toEqual([1]);

      // Another head notification runs an immediate sync before the timer fires.
      feed.fire({ streamId: STREAM_A, seq: 2, acknowledgedSeq: 1 });
      await vi.advanceTimersByTimeAsync(0);
      expect(applier.applied).toEqual([1, 2]);
      expect(harness.acks).toEqual([1, 2]);

      // The pending retry timer is cleared: advancing past it runs no further sync.
      const listCalls = harness.listRequests.length;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(harness.listRequests.length).toBe(listCalls);
      expect(harness.acks).toEqual([1, 2]);
      stream.stop();
    } finally {
      errorSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  test('a successful sync resets the delay so a later failure retries after 1 s', async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const harness = createGateway({ entries: [entry(1), entry(2)] });
      const memory = createMemoryStore();
      const applier = createApplier();
      const realApply = applier.apply;
      let failingSeq: number | undefined = 2;
      applier.apply = async (candidate) => {
        if (candidate.seq === failingSeq) {
          failingSeq = undefined;
          throw new Error(`seq ${candidate.seq} threw`);
        }
        await realApply(candidate);
      };
      const feed = createFeedStub();
      const stream = streamFor(harness, memory.store, applier);

      await stream.start(feed.feed);
      expect(applier.applied).toEqual([1]);
      expect(harness.acks).toEqual([]);

      // The retry after 1 s succeeds and resets the backoff delay.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(applier.applied).toEqual([1, 2]);
      expect(harness.acks).toEqual([2]);

      // A later failure at a doubled delay would log 2000ms; the reset makes it 1000ms.
      failingSeq = 3;
      harness.addEntries(entry(3));
      harness.raiseHead(3);
      feed.fire({ streamId: STREAM_A, seq: 3, acknowledgedSeq: 2 });
      await vi.advanceTimersByTimeAsync(0);
      expect(applier.applied).toEqual([1, 2]);
      expect(errorSpy).toHaveBeenLastCalledWith(
        expect.stringContaining('sync failed at seq 3 (attempt 1); retrying in 1000ms:'),
        expect.any(Error)
      );

      await vi.advanceTimersByTimeAsync(1_000);
      expect(applier.applied).toEqual([1, 2, 3]);
      expect(harness.acks).toEqual([2, 3]);
      stream.stop();
    } finally {
      errorSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  test('stop clears the pending sync retry and no apply runs afterwards', async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const harness = createGateway({ entries: [entry(1), entry(2)] });
      const memory = createMemoryStore();
      const applier = createApplier();
      const realApply = applier.apply;
      let failSeq2 = true;
      applier.apply = async (candidate) => {
        if (candidate.seq === 2 && failSeq2) {
          failSeq2 = false;
          throw new Error('handler threw');
        }
        await realApply(candidate);
      };
      const stream = streamFor(harness, memory.store, applier);

      await stream.start();
      expect(applier.applied).toEqual([1]);

      stream.stop();
      await vi.advanceTimersByTimeAsync(5_000);

      expect(applier.applied).toEqual([1]);
      expect(harness.acks).toEqual([]);
      expect(stream.appliedSeq()).toBe(1);
    } finally {
      errorSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  test('a stream read failure schedules the same retry', async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const harness = createGateway({ entries: [entry(1)] });
      const memory = createMemoryStore();
      const applier = createApplier();
      const realList = harness.gateway.listAfterSeq;
      let listCalls = 0;
      harness.gateway.listAfterSeq = async (afterSeq, limit) => {
        listCalls += 1;
        if (listCalls === 1) throw new Error('stream read failed');
        return realList(afterSeq, limit);
      };
      const stream = streamFor(harness, memory.store, applier);

      await stream.start();

      expect(listCalls).toBe(1);
      expect(applier.applied).toEqual([]);
      expect(harness.acks).toEqual([]);

      await vi.advanceTimersByTimeAsync(1_000);

      expect(listCalls).toBe(2);
      expect(applier.applied).toEqual([1]);
      expect(harness.acks).toEqual([1]);
      stream.stop();
    } finally {
      errorSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe('machine action stream feed head reuse', () => {
  test('a bound-consistent feed head skips getHead and still lists new entries', async () => {
    const harness = createGateway();
    const memory = createMemoryStore();
    const applier = createApplier();
    const feed = createFeedStub();
    const stream = streamFor(harness, memory.store, applier);

    await stream.start(feed.feed);
    expect(harness.getHeadCalls()).toBe(1);
    expect(harness.listRequests).toHaveLength(1);

    harness.addEntries(entry(1));
    harness.raiseHead(1);
    feed.fire({ streamId: STREAM_A, seq: 1, acknowledgedSeq: 0 });
    await tick();
    await tick();

    expect(harness.getHeadCalls()).toBe(1);
    expect(harness.listRequests.map((request) => request.afterSeq)).toEqual([0, 0]);
    expect(applier.applied).toEqual([1]);
    expect(harness.acks).toEqual([1]);
    stream.stop();
  });

  test('a feed head at the cursor skips listAfterSeq and retries a lagging acknowledgement', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const harness = createGateway({
        entries: [entry(1)],
        head: { streamId: STREAM_A, seq: 1, acknowledgedSeq: 0 },
      });
      const originalAck = harness.gateway.acknowledge;
      let failedOnce = false;
      harness.gateway.acknowledge = async (streamId, appliedSeq) => {
        if (!failedOnce) {
          failedOnce = true;
          throw new Error('network blip');
        }
        return originalAck(streamId, appliedSeq);
      };
      const memory = createMemoryStore({ streamId: STREAM_A, appliedSeq: 1 });
      const applier = createApplier();
      const feed = createFeedStub();
      const stream = streamFor(harness, memory.store, applier);

      await stream.start(feed.feed);
      expect(harness.getHeadCalls()).toBe(1);
      expect(harness.listRequests).toEqual([{ afterSeq: 1, limit: 100 }]);
      expect(harness.acks).toEqual([]);

      // A feed head at the cursor avoids both reads and retries the ack.
      feed.fire({ streamId: STREAM_A, seq: 1, acknowledgedSeq: 0 });
      await vi.advanceTimersByTimeAsync(0);
      expect(harness.getHeadCalls()).toBe(1);
      expect(harness.listRequests).toHaveLength(1);
      expect(harness.acks).toEqual([1]);

      // The confirmed ack clears the pending retry timer.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(harness.acks).toEqual([1]);
      stream.stop();
    } finally {
      warnSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  test('a feed head with another stream id falls back to getHead before resetting', async () => {
    const harness = createGateway({
      entries: [entry(1), entry(2)],
      head: { streamId: STREAM_A, seq: 2, acknowledgedSeq: 2 },
    });
    const memory = createMemoryStore({ streamId: STREAM_A, appliedSeq: 2 });
    const applier = createApplier();
    const feed = createFeedStub();
    const stream = streamFor(harness, memory.store, applier);
    await stream.start(feed.feed);
    expect(harness.getHeadCalls()).toBe(1);

    harness.setStreamId(STREAM_B);
    harness.setHead({ streamId: STREAM_B, seq: 2, acknowledgedSeq: 0 });
    feed.fire({ streamId: STREAM_B, seq: 2, acknowledgedSeq: 0 });
    await tick();
    await tick();

    expect(harness.getHeadCalls()).toBe(2);
    expect(applier.resets()).toBe(1);
    expect(applier.applied).toEqual([1, 2]);
    expect(harness.acks).toEqual([2]);
    expect(harness.ackStreamIds).toEqual([STREAM_B]);
    expect(memory.current()).toEqual({ streamId: STREAM_B, appliedSeq: 2 });
    stream.stop();
  });

  test('a feed head behind the cursor falls back to getHead before resetting', async () => {
    const harness = createGateway({
      entries: [entry(1), entry(2)],
      head: { streamId: STREAM_A, seq: 2, acknowledgedSeq: 2 },
    });
    const memory = createMemoryStore({ streamId: STREAM_A, appliedSeq: 2 });
    const applier = createApplier();
    const feed = createFeedStub();
    const stream = streamFor(harness, memory.store, applier);
    await stream.start(feed.feed);
    expect(harness.getHeadCalls()).toBe(1);

    harness.setHead({ streamId: STREAM_A, seq: 1, acknowledgedSeq: 0 });
    feed.fire({ streamId: STREAM_A, seq: 1, acknowledgedSeq: 0 });
    await tick();
    await tick();

    expect(harness.getHeadCalls()).toBe(2);
    expect(applier.resets()).toBe(1);
    expect(applier.applied).toEqual([1, 2]);
    expect(harness.acks).toEqual([2]);
    expect(memory.current()).toEqual({ streamId: STREAM_A, appliedSeq: 2 });
    stream.stop();
  });

  test('a failed feed-driven sync clears the pending head so the retry reads the head', async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const harness = createGateway();
      const memory = createMemoryStore();
      const applier = createApplier();
      const realApply = applier.apply;
      let failOnce = true;
      applier.apply = async (candidate) => {
        if (candidate.seq === 1 && failOnce) {
          failOnce = false;
          throw new Error('handler threw');
        }
        await realApply(candidate);
      };
      const feed = createFeedStub();
      const stream = streamFor(harness, memory.store, applier);

      await stream.start(feed.feed);
      expect(harness.getHeadCalls()).toBe(1);

      harness.addEntries(entry(1));
      harness.raiseHead(1);
      feed.fire({ streamId: STREAM_A, seq: 1, acknowledgedSeq: 0 });
      await vi.advanceTimersByTimeAsync(0);

      expect(harness.getHeadCalls()).toBe(1);
      expect(applier.applied).toEqual([]);
      expect(harness.acks).toEqual([]);

      await vi.advanceTimersByTimeAsync(1_000);

      expect(harness.getHeadCalls()).toBe(2);
      expect(applier.applied).toEqual([1]);
      expect(harness.acks).toEqual([1]);
      stream.stop();
    } finally {
      errorSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe('machine action stream concurrency lanes', () => {
  test('lane entries with distinct keys overlap and the cursor advances after both resolve', async () => {
    const harness = createGateway({
      entries: [entry(1, 'fake_a', 'lane-a'), entry(2, 'fake_a', 'lane-b')],
    });
    const memory = createMemoryStore();
    const started: number[] = [];
    const gates = new Map([
      [1, deferred()],
      [2, deferred()],
    ]);
    const applier: MachineActionApplier<TestEntry> = {
      reset: () => undefined,
      apply: async (candidate) => {
        started.push(candidate.seq);
        await gates.get(candidate.seq)!.promise;
      },
      concurrencyKey: (candidate) => candidate.tag,
      updateSyncPosition: () => undefined,
    };
    const stream = createMachineActionStream({
      machineId: 'machine-1',
      runtime: createNodeMachineActionRuntime(),
      gateway: harness.gateway,
      store: memory.store,
      applier,
    });

    const running = stream.start();
    await vi.waitFor(() => expect(started).toEqual([1, 2]));
    expect(stream.appliedSeq()).toBe(0);
    expect(memory.current()).toEqual({ streamId: STREAM_A, appliedSeq: 0 });
    expect(harness.acks).toEqual([]);

    gates.get(1)!.resolve();
    await tick();
    expect(stream.appliedSeq()).toBe(0);
    expect(memory.current()).toEqual({ streamId: STREAM_A, appliedSeq: 0 });

    gates.get(2)!.resolve();
    await running;

    expect(stream.appliedSeq()).toBe(2);
    expect(memory.current()).toEqual({ streamId: STREAM_A, appliedSeq: 2 });
    expect(harness.acks).toEqual([2]);
    stream.stop();
  });

  test('lane entries with one key run serially in seq order', async () => {
    const harness = createGateway({
      entries: [entry(1, 'fake_a', 'slot'), entry(2, 'fake_a', 'slot')],
    });
    const memory = createMemoryStore();
    const started: number[] = [];
    const finished: number[] = [];
    const firstGate = deferred();
    const applier: MachineActionApplier<TestEntry> = {
      reset: () => undefined,
      apply: async (candidate) => {
        started.push(candidate.seq);
        if (candidate.seq === 1) await firstGate.promise;
        finished.push(candidate.seq);
      },
      concurrencyKey: () => 'slot',
    };
    const stream = createMachineActionStream({
      machineId: 'machine-1',
      runtime: createNodeMachineActionRuntime(),
      gateway: harness.gateway,
      store: memory.store,
      applier,
    });

    const running = stream.start();
    await vi.waitFor(() => expect(started).toEqual([1]));
    await tick();
    expect(started).toEqual([1]);
    expect(finished).toEqual([]);
    expect(stream.appliedSeq()).toBe(0);

    firstGate.resolve();
    await running;

    expect(started).toEqual([1, 2]);
    expect(finished).toEqual([1, 2]);
    expect(stream.appliedSeq()).toBe(2);
    expect(harness.acks).toEqual([2]);
    stream.stop();
  });

  test('a barrier waits for a prior lane run and a later lane waits for the barrier', async () => {
    const harness = createGateway({
      entries: [
        entry(1, 'fake_a', 'lane-a'),
        entry(2, 'fake_b', 'barrier'),
        entry(3, 'fake_a', 'lane-b'),
      ],
    });
    const memory = createMemoryStore();
    const events: string[] = [];
    const laneGate = deferred();
    const barrierGate = deferred();
    const applier: MachineActionApplier<TestEntry> = {
      reset: () => undefined,
      apply: async (candidate) => {
        events.push(`start:${candidate.seq}`);
        if (candidate.seq === 1) await laneGate.promise;
        if (candidate.seq === 2) await barrierGate.promise;
        events.push(`end:${candidate.seq}`);
      },
      concurrencyKey: (candidate) => (candidate.kind === 'fake_a' ? candidate.tag : undefined),
    };
    const stream = createMachineActionStream({
      machineId: 'machine-1',
      runtime: createNodeMachineActionRuntime(),
      gateway: harness.gateway,
      store: memory.store,
      applier,
    });

    const running = stream.start();
    await vi.waitFor(() => expect(events).toEqual(['start:1']));
    await tick();
    expect(events).toEqual(['start:1']);

    laneGate.resolve();
    await vi.waitFor(() => expect(events).toEqual(['start:1', 'end:1', 'start:2']));
    expect(stream.appliedSeq()).toBe(1);

    barrierGate.resolve();
    await running;

    expect(events).toEqual(['start:1', 'end:1', 'start:2', 'end:2', 'start:3', 'end:3']);
    expect(stream.appliedSeq()).toBe(3);
    stream.stop();
  });

  test('a rejected lane holds the cursor, waits for every lane to settle, and retries the run', async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const harness = createGateway({
        entries: [entry(1, 'fake_a', 'lane-a'), entry(2, 'fake_a', 'lane-b')],
      });
      const memory = createMemoryStore();
      const attempts: number[] = [];
      const laneGate = deferred();
      let failLaneB = true;
      const applier: MachineActionApplier<TestEntry> = {
        reset: () => undefined,
        apply: async (candidate) => {
          attempts.push(candidate.seq);
          if (candidate.seq === 1) {
            await laneGate.promise;
            return;
          }
          if (failLaneB) {
            failLaneB = false;
            throw new Error('lane b failed');
          }
        },
        concurrencyKey: (candidate) => candidate.tag,
      };
      const stream = createMachineActionStream({
        machineId: 'machine-1',
        runtime: createNodeMachineActionRuntime(),
        gateway: harness.gateway,
        store: memory.store,
        applier,
      });

      const running = stream.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(attempts).toEqual([1, 2]);
      // Lane B already rejected, but the run waits for lane A to settle.
      expect(stream.appliedSeq()).toBe(0);
      expect(memory.current()).toEqual({ streamId: STREAM_A, appliedSeq: 0 });

      laneGate.resolve();
      await running;
      expect(stream.appliedSeq()).toBe(0);
      expect(memory.current()).toEqual({ streamId: STREAM_A, appliedSeq: 0 });
      expect(harness.acks).toEqual([]);

      await vi.advanceTimersByTimeAsync(1_000);

      expect(attempts).toEqual([1, 2, 1, 2]);
      expect(stream.appliedSeq()).toBe(2);
      expect(memory.current()).toEqual({ streamId: STREAM_A, appliedSeq: 2 });
      expect(harness.acks).toEqual([2]);
      stream.stop();
    } finally {
      errorSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  test('a gap inside a lane run stops at the prefix and applies the gap later', async () => {
    const harness = createGateway({
      entries: [
        entry(1, 'fake_a', 'lane-a'),
        entry(2, 'fake_a', 'lane-b'),
        entry(4, 'fake_a', 'lane-c'),
      ],
    });
    const memory = createMemoryStore();
    const applied: number[] = [];
    const applier: MachineActionApplier<TestEntry> = {
      reset: () => undefined,
      apply: async (candidate) => {
        applied.push(candidate.seq);
      },
      concurrencyKey: (candidate) => candidate.tag,
    };
    const feed = createFeedStub();
    const stream = createMachineActionStream({
      machineId: 'machine-1',
      runtime: createNodeMachineActionRuntime(),
      gateway: harness.gateway,
      store: memory.store,
      applier,
    });

    await stream.start(feed.feed);
    expect(applied).toEqual([1, 2]);
    expect(stream.appliedSeq()).toBe(2);
    expect(harness.acks).toEqual([2]);

    harness.entries.push(entry(3, 'fake_a', 'lane-c'));
    harness.raiseHead(4);
    feed.fire({ streamId: STREAM_A, seq: 4, acknowledgedSeq: 2 });
    await tick();
    await tick();

    expect(applied).toEqual([1, 2, 3, 4]);
    expect(stream.appliedSeq()).toBe(4);
    expect(harness.acks).toEqual([2, 4]);
    stream.stop();
  });
});

describe('machine action stream entry kinds', () => {
  test('the base entry contract orders by `seq` and carries a `kind`', () => {
    const value: MachineActionStreamEntryLike = entry(7);
    expect(value.seq).toBe(7);
    expect(value.kind).toBe('fake_a');
  });
});
