/**
 * Regression test for play-to-started latency through the machine action stream.
 *
 * Uses only the public stream port: a fake gateway, a feed stub, a memory
 * cursor store, and a lane-aware applier. Deferred promises prove overlap,
 * per-role order, barrier order, and retry without wall-clock thresholds.
 */
import { describe, expect, test, vi } from 'vitest';

import { createMachineActionStream } from './sync-machine-action-stream.js';
import type { MachineActionApplier } from '../../../domain/entities/machine-action-stream-ports.js';
import type {
  MachineActionStreamHead,
  MachineSyncCursor,
} from '../../../domain/entities/machine-action-stream.js';
import { createNodeMachineActionRuntime } from '../../adapters/node-machine-action-runtime.js';
import type {
  MachineActionStreamFeedPort,
  MachineActionStreamGateway,
  MachineSyncCursorStore,
} from '../entities/ports.js';

type LatencyEntry =
  { seq: number; kind: 'start'; role: string } | { seq: number; kind: 'stop'; role: string };

const STREAM_ID = 'stream-latency';
const ROOM_ID = 'room-1';

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Fake backend port: one stream identity, entries, and the acknowledged cursor. */
function createGateway(entries: LatencyEntry[] = []) {
  const stored = [...entries];
  let head: MachineActionStreamHead = {
    streamId: STREAM_ID,
    seq: stored.reduce((max, entry) => Math.max(max, entry.seq), 0),
    acknowledgedSeq: 0,
  };
  let getHeadCalls = 0;
  let listCalls = 0;
  const acks: number[] = [];

  const gateway: MachineActionStreamGateway<LatencyEntry> = {
    getHead: async () => {
      getHeadCalls += 1;
      return { ...head };
    },
    listAfterSeq: async (afterSeq, limit) => {
      listCalls += 1;
      const rest = stored
        .filter((entry) => entry.seq > afterSeq)
        .sort((left, right) => left.seq - right.seq);
      return {
        streamId: head.streamId,
        entries: rest.slice(0, limit),
        hasMore: rest.length > limit,
      };
    },
    acknowledge: async (streamId, appliedSeq) => {
      if (streamId === head.streamId) {
        head = { ...head, acknowledgedSeq: Math.max(head.acknowledgedSeq, appliedSeq) };
      }
      acks.push(appliedSeq);
      return { streamId: head.streamId, acknowledgedSeq: head.acknowledgedSeq };
    },
  };

  return {
    gateway,
    entries: stored,
    acks,
    getHeadCalls: () => getHeadCalls,
    listCalls: () => listCalls,
    raiseHead(seq: number) {
      head = { ...head, seq: Math.max(head.seq, seq) };
    },
  };
}

/** In-memory durable cursor store that records every persisted position. */
function createStore() {
  let cursor: MachineSyncCursor | undefined;
  const saved: number[] = [];
  const store: MachineSyncCursorStore = {
    get: () => (cursor === undefined ? null : { state: cursor }),
    save: (_key, state) => {
      cursor = state;
      saved.push(state.appliedSeq);
    },
  };
  return { store, saved, current: () => cursor };
}

function createFeedStub() {
  let listener: ((head: MachineActionStreamHead) => void) | undefined;
  const feed: MachineActionStreamFeedPort = {
    subscribe: (next) => {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
  };
  return {
    feed,
    fire: (head: MachineActionStreamHead) => listener?.(head),
  };
}

/**
 * Lane-aware applier: ordinary starts use the agent slot as the lane key and
 * stops stay barriers, matching the composite applier policy.
 */
function createLaneApplier(
  onApply?: (entry: LatencyEntry) => Promise<void> | void
): MachineActionApplier<LatencyEntry> {
  return {
    reset: () => undefined,
    apply: async (entry) => {
      await onApply?.(entry);
    },
    concurrencyKey: (entry) =>
      entry.kind === 'start' ? `agent:${ROOM_ID}:${entry.role.toLowerCase()}:/repo` : undefined,
  };
}

function streamFor(
  gateway: MachineActionStreamGateway<LatencyEntry>,
  store: MachineSyncCursorStore,
  applier: MachineActionApplier<LatencyEntry>
) {
  return createMachineActionStream({
    machineId: 'machine-1',
    runtime: createNodeMachineActionRuntime(),
    gateway,
    store,
    applier,
  });
}

describe('machine action stream start latency', () => {
  test('a bound feed head skips getHead and lists the new entries once', async () => {
    const harness = createGateway();
    const memory = createStore();
    const feed = createFeedStub();
    const stream = streamFor(harness.gateway, memory.store, createLaneApplier());

    await stream.start(feed.feed);
    expect(harness.getHeadCalls()).toBe(1);
    expect(harness.listCalls()).toBe(1);

    harness.entries.push({ seq: 1, kind: 'start', role: 'builder' });
    harness.raiseHead(1);
    feed.fire({ streamId: STREAM_ID, seq: 1, acknowledgedSeq: 0 });
    await vi.waitFor(() => expect(harness.acks).toEqual([1]));

    expect(harness.getHeadCalls()).toBe(1);
    expect(harness.listCalls()).toBe(2);
    expect(stream.appliedSeq()).toBe(1);
    stream.stop();
  });

  test('two contiguous starts for distinct roles overlap', async () => {
    const harness = createGateway([
      { seq: 1, kind: 'start', role: 'builder' },
      { seq: 2, kind: 'start', role: 'reviewer' },
    ]);
    const memory = createStore();
    const started: number[] = [];
    const gates = new Map([
      [1, deferred()],
      [2, deferred()],
    ]);
    const applier = createLaneApplier(async (entry) => {
      started.push(entry.seq);
      await gates.get(entry.seq)!.promise;
    });

    const stream = streamFor(harness.gateway, memory.store, applier);
    const running = stream.start();
    await vi.waitFor(() => expect(started).toEqual([1, 2]));

    // Neither lane has resolved: the cursor is still at zero and nothing persists.
    expect(stream.appliedSeq()).toBe(0);
    expect(memory.saved).toEqual([0]);
    expect(harness.acks).toEqual([]);

    gates.get(1)!.resolve();
    await tick();
    expect(stream.appliedSeq()).toBe(0);
    expect(memory.saved).toEqual([0]);
    expect(harness.acks).toEqual([]);

    gates.get(2)!.resolve();
    await running;

    expect(stream.appliedSeq()).toBe(2);
    expect(memory.saved).toEqual([0, 2]);
    expect(harness.acks).toEqual([2]);
    stream.stop();
  });

  test('two starts for one role do not overlap', async () => {
    const harness = createGateway([
      { seq: 1, kind: 'start', role: 'builder' },
      { seq: 2, kind: 'start', role: 'builder' },
    ]);
    const memory = createStore();
    const started: number[] = [];
    const finished: number[] = [];
    const firstGate = deferred();
    const applier = createLaneApplier(async (entry) => {
      started.push(entry.seq);
      if (entry.seq === 1) await firstGate.promise;
      finished.push(entry.seq);
    });

    const stream = streamFor(harness.gateway, memory.store, applier);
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

  test('a stop after two starts waits for both starts', async () => {
    const harness = createGateway([
      { seq: 1, kind: 'start', role: 'builder' },
      { seq: 2, kind: 'start', role: 'reviewer' },
      { seq: 3, kind: 'stop', role: 'builder' },
    ]);
    const memory = createStore();
    const events: string[] = [];
    const gates = new Map([
      [1, deferred()],
      [2, deferred()],
    ]);
    const applier = createLaneApplier(async (entry) => {
      if (entry.kind === 'start') {
        events.push(`start:${entry.seq}`);
        await gates.get(entry.seq)!.promise;
        events.push(`end:${entry.seq}`);
        return;
      }
      events.push(`stop:${entry.seq}`);
    });

    const stream = streamFor(harness.gateway, memory.store, applier);
    const running = stream.start();
    await vi.waitFor(() => expect(events).toEqual(['start:1', 'start:2']));
    expect(events).not.toContain('stop:3');

    gates.get(1)!.resolve();
    await tick();
    expect(events).toEqual(['start:1', 'start:2', 'end:1']);
    expect(stream.appliedSeq()).toBe(0);

    gates.get(2)!.resolve();
    await running;

    expect(events).toEqual(['start:1', 'start:2', 'end:1', 'end:2', 'stop:3']);
    expect(stream.appliedSeq()).toBe(3);
    expect(harness.acks).toEqual([3]);
    stream.stop();
  });

  test('a start after a stop waits for the stop', async () => {
    const harness = createGateway([
      { seq: 1, kind: 'stop', role: 'builder' },
      { seq: 2, kind: 'start', role: 'builder' },
    ]);
    const memory = createStore();
    const events: string[] = [];
    const stopGate = deferred();
    const applier = createLaneApplier(async (entry) => {
      events.push(`${entry.kind}:${entry.seq}`);
      if (entry.kind === 'stop') await stopGate.promise;
    });

    const stream = streamFor(harness.gateway, memory.store, applier);
    const running = stream.start();
    await vi.waitFor(() => expect(events).toEqual(['stop:1']));
    await tick();

    expect(events).toEqual(['stop:1']);
    expect(stream.appliedSeq()).toBe(0);

    stopGate.resolve();
    await running;

    expect(events).toEqual(['stop:1', 'start:2']);
    expect(stream.appliedSeq()).toBe(2);
    expect(harness.acks).toEqual([2]);
    stream.stop();
  });

  test('a rejected start holds the cursor and retries the run after 1 second', async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const harness = createGateway([
        { seq: 1, kind: 'start', role: 'builder' },
        { seq: 2, kind: 'start', role: 'reviewer' },
      ]);
      const memory = createStore();
      const attempts: number[] = [];
      const builderGate = deferred();
      let failReviewer = true;
      const applier = createLaneApplier(async (entry) => {
        attempts.push(entry.seq);
        if (entry.seq === 1) await builderGate.promise;
        if (entry.seq === 2 && failReviewer) {
          failReviewer = false;
          throw new Error('reviewer start rejected');
        }
      });

      const stream = streamFor(harness.gateway, memory.store, applier);
      const running = stream.start();
      await vi.advanceTimersByTimeAsync(0);
      // The reviewer lane rejected, but the run waits for the builder lane to settle.
      expect(attempts).toEqual([1, 2]);
      expect(stream.appliedSeq()).toBe(0);

      builderGate.resolve();
      await running;

      expect(stream.appliedSeq()).toBe(0);
      expect(memory.current()).toEqual({ streamId: STREAM_ID, appliedSeq: 0 });
      expect(harness.acks).toEqual([]);

      await vi.advanceTimersByTimeAsync(1_000);

      expect(attempts).toEqual([1, 2, 1, 2]);
      expect(stream.appliedSeq()).toBe(2);
      expect(memory.current()).toEqual({ streamId: STREAM_ID, appliedSeq: 2 });
      expect(harness.acks).toEqual([2]);
      stream.stop();
    } finally {
      errorSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});
