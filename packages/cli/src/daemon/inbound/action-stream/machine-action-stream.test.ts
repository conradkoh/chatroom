import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test, vi } from 'vitest';

import type { MachineActionStreamFeed } from './machine-action-stream-feed.js';
import {
  createMachineActionStream,
  type MachineActionApplier,
  type MachineActionStreamGateway,
  type MachineSyncCursorStore,
} from './machine-action-stream.js';
import type {
  MachineActionStreamEntryLike,
  MachineActionStreamHead,
  MachineSyncCursor,
  MachineSyncPosition,
} from '../../domain/entities/machine-action-stream.js';
import { createInboxStateStore } from '../../infrastructure/inbox/index.js';

/** One test entry kind; a second kind proves the shared cursor orders every kind. */
type TestEntry = { seq: number; kind: 'fake_a' | 'fake_b'; tag: string };

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function entry(seq: number, kind: TestEntry['kind'] = 'fake_a', tag = `tag-${seq}`): TestEntry {
  return { seq, kind, tag };
}

function maxSeq(entries: readonly TestEntry[]): number {
  return entries.reduce((max, candidate) => Math.max(max, candidate.seq), 0);
}

/** Fake backend port: owns the head, the entries, and the acknowledged cursor. */
function createGateway(initial: { entries?: TestEntry[]; head?: MachineActionStreamHead } = {}) {
  const entries: TestEntry[] = [...(initial.entries ?? [])];
  let head: MachineActionStreamHead = initial.head ?? {
    seq: maxSeq(entries),
    acknowledgedSeq: 0,
  };
  let listOverride: TestEntry[] | undefined;
  let ackGate: Promise<void> | undefined;
  let releaseAckGate: () => void = () => undefined;
  let onAckStarted: (() => void) | undefined;
  const acks: number[] = [];
  const listRequests: { afterSeq: number; limit: number }[] = [];

  const gateway: MachineActionStreamGateway<TestEntry> = {
    getHead: async () => ({ ...head }),
    listAfterSeq: async (afterSeq, limit) => {
      listRequests.push({ afterSeq, limit });
      if (listOverride !== undefined) {
        const replayed = [...listOverride].sort((a, b) => a.seq - b.seq);
        return { entries: replayed.slice(0, limit), hasMore: replayed.length > limit };
      }
      const after = entries
        .filter((candidate) => candidate.seq > afterSeq)
        .sort((a, b) => a.seq - b.seq);
      return { entries: after.slice(0, limit), hasMore: after.length > limit };
    },
    acknowledge: async (appliedSeq) => {
      onAckStarted?.();
      if (ackGate) await ackGate;
      acks.push(appliedSeq);
      head = { ...head, acknowledgedSeq: Math.max(head.acknowledgedSeq, appliedSeq) };
      return { acknowledgedSeq: head.acknowledgedSeq };
    },
  };

  return {
    gateway,
    entries,
    acks,
    listRequests,
    setHead(next: MachineActionStreamHead) {
      head = next;
    },
    raiseHead(seq: number) {
      head = { ...head, seq: Math.max(head.seq, seq) };
    },
    addEntries(...added: TestEntry[]) {
      entries.push(...added);
    },
    /** Forces the next list reads to return these entries, simulating a replay. */
    setListOverride(replay: TestEntry[] | undefined) {
      listOverride = replay;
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
  readonly positions: MachineSyncPosition[];
}

function createApplier(ops: string[] = []): RecordedApplier {
  const applied: number[] = [];
  const positions: MachineSyncPosition[] = [];
  return {
    applied,
    positions,
    apply: async (candidate) => {
      ops.push(`apply:${candidate.seq}`);
      applied.push(candidate.seq);
    },
    updateSyncPosition: (position) => {
      positions.push(position);
    },
  };
}

function createFeedStub() {
  let listener: ((head: MachineActionStreamHead) => void) | undefined;
  let unsubscribes = 0;
  const feed: MachineActionStreamFeed = {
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
    // Service state persists through the applier, the cursor persists after it,
    // and the acknowledgement runs only after the full prefix is durable.
    expect(memory.ops).toEqual(['apply:1', 'save:1', 'apply:2', 'save:2', 'apply:3', 'save:3']);
    expect(harness.acks).toEqual([3]);
    expect(memory.current()).toEqual({ appliedSeq: 3 });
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
    feed.fire({ seq: 3, acknowledgedSeq: 1 });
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
    feed.fire({ seq: 3, acknowledgedSeq: 2 });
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

    // A new process reads the cursor back from SQLite and finds the stream at the head.
    const restarted = createGateway({
      entries: [entry(1), entry(2)],
      head: { seq: 2, acknowledgedSeq: 2 },
    });
    const restartedStore = createInboxStateStore(dbPath);
    const restartedApplier = createApplier();
    const restartedStream = streamFor(restarted, restartedStore, restartedApplier);
    try {
      await restartedStream.start();

      expect(restartedApplier.applied).toEqual([]);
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
      head: { seq: 2, acknowledgedSeq: 1 },
    });
    const memory = createMemoryStore({ appliedSeq: 2 });
    const applier = createApplier();
    const stream = streamFor(harness, memory.store, applier);

    await stream.start();

    expect(applier.applied).toEqual([]);
    expect(harness.acks).toEqual([2]);
    stream.stop();
  });

  test('a failed acknowledgement retries until the backend confirms', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const harness = createGateway({ entries: [entry(1)] });
      const originalAck = harness.gateway.acknowledge;
      let failedOnce = false;
      harness.gateway.acknowledge = async (appliedSeq) => {
        if (!failedOnce) {
          failedOnce = true;
          throw new Error('network blip');
        }
        return originalAck(appliedSeq);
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
      gateway: harness.gateway,
      store: memory.store,
      applier: {
        apply: async (candidate) => {
          dispatched.push(`${candidate.kind}:${candidate.tag}`);
        },
      },
    });

    await stream.start();

    expect(dispatched).toEqual(['fake_a:first', 'fake_b:second']);
    expect(harness.acks).toEqual([2]);
    expect(memory.current()).toEqual({ appliedSeq: 2 });
  });

  test('a gap in the second kind blocks the first kind: per-kind cursors are impossible', async () => {
    const harness = createGateway({ entries: [entry(1, 'fake_a'), entry(3, 'fake_a')] });
    const memory = createMemoryStore();
    const dispatched: string[] = [];
    const feed = createFeedStub();
    const stream = createMachineActionStream<TestEntry>({
      machineId: 'machine-1',
      gateway: harness.gateway,
      store: memory.store,
      applier: {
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
    feed.fire({ seq: 3, acknowledgedSeq: 1 });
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
    feed.fire({ seq: 1, acknowledgedSeq: 0 });
    await ackStartedPromise;

    // Seq 1 is applied and persisted; its cursor acknowledgement is in flight.
    expect(applier.applied).toEqual([1]);
    expect(applier.positions.at(-1)).toEqual({ appliedSeq: 1, headSeq: 1 });

    // A head at seq 2 arrives while the chain is busy: report syncing at once.
    harness.addEntries(entry(2));
    harness.raiseHead(2);
    feed.fire({ seq: 2, acknowledgedSeq: 0 });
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
    feed.fire({ seq: 1, acknowledgedSeq: 0 });
    await tick();
    await tick();
    expect(harness.acks).toEqual([1]);

    // The same head arrives again: the cursor already reached it.
    feed.fire({ seq: 1, acknowledgedSeq: 1 });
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
    feed.fire({ seq: 1, acknowledgedSeq: 0 });
    await tick();
    await tick();
    expect(applier.applied).toEqual([1]);

    stream.stop();
    expect(feed.unsubscribes()).toBe(1);

    harness.addEntries(entry(2));
    harness.raiseHead(2);
    feed.fire({ seq: 2, acknowledgedSeq: 1 });
    await tick();
    await tick();
    expect(applier.applied).toEqual([1]);
    expect(harness.acks).toEqual([1]);
  });

  test('a malformed durable cursor resets to zero and replays the stream', async () => {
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
      expect(applier.applied).toEqual([1, 2]);
      expect(memoryOps).toEqual(['save:1', 'save:2']);
      expect(harness.listRequests[0]).toEqual({ afterSeq: 0, limit: 100 });
      stream.stop();
    } finally {
      warnSpy.mockRestore();
    }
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

describe('machine action stream entry kinds', () => {
  test('the base entry contract orders by `seq` and carries a `kind`', () => {
    const value: MachineActionStreamEntryLike = entry(7);
    expect(value.seq).toBe(7);
    expect(value.kind).toBe('fake_a');
  });
});
