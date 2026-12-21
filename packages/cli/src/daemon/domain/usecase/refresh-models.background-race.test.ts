/**
 * Model refresh — concurrent pushes must not lose per-harness updates, and
 * discovery cycles must not interleave.
 *
 * Drives startBackgroundModelDiscoveryEffect / refreshModelsEffect through the
 * real daemon layers (daemonSessionToLayers). Substitutes only the ports:
 * backend mutation, catalog query client, harness services, generated api refs,
 * and machine registration.
 *
 * The last block proves cycle ordering: one shared `modelsRefreshLock` means a
 * manual cycle cannot read its source while a background cycle is in flight, so
 * a slower, older read can never publish over a newer one.
 */

import { Effect, Fiber } from 'effect';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { daemonSessionToLayers } from '../../entry/daemon-layers.js';
import type { DaemonSessionInit } from '../../entry/daemon-types.js';
import { refreshModelsEffect, startBackgroundModelDiscoveryEffect } from './refresh-models.js';
import { createMockDaemonSessionInit } from '../../entry/testing/index.js';
import type * as MachineModule from '../../../infrastructure/machine/index.js';
import type { RemoteAgentService } from '../../infrastructure/local/harness/services/remote-agent-service.js';

vi.mock('../../../api.js', () => ({
  api: {
    machines: { refreshCapabilities: 'mock-refreshCapabilities' },
    harnesses: {
      claudeSdk: { listModels: 'mock-claudeSdk-listModels' },
    },
  },
}));

vi.mock('../../../infrastructure/machine/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof MachineModule>()),
  ensureMachineRegistered: vi.fn().mockResolvedValue({
    machineId: 'test-machine-id',
    hostname: 'test-host',
    os: 'darwin',
    registeredAt: '2026-01-01T00:00:00Z',
    lastSyncedAt: '2026-01-01T00:00:00Z',
    availableHarnesses: [],
    harnessVersions: {},
  }),
}));

const OLD = ['anthropic/claude-fable-5-1'];
const NEW = ['anthropic/claude-fable-5-2', 'anthropic/claude-fable-5-1'];
const CURSOR_CACHED = ['cursor/c1'];
const CURSOR_DISCOVERED = ['cursor/c1', 'cursor/c2'];

/** What the backend must hold once every harness has been discovered. */
const EXPECTED_FINAL = { 'claude-sdk': NEW, 'cursor-sdk': CURSOR_DISCOVERED };

const STORED_CODEX = ['openai/gpt-6.1-sol', 'openai/gpt-6.1-sol[reasoning=none]'];
const OLDER_CODEX = ['openai/gpt-6.1-sol'];
const NEWER_CODEX = ['openai/gpt-6.2-sol', 'openai/gpt-6.2-sol[reasoning=none]'];

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Records how many calls are in flight at once. */
function concurrencyProbe() {
  let inFlight = 0;
  const probe = { max: 0 };
  const track = async <T>(work: () => Promise<T>): Promise<T> => {
    inFlight++;
    probe.max = Math.max(probe.max, inFlight);
    try {
      return await work();
    } finally {
      inFlight--;
    }
  };
  return { probe, track };
}

function setup() {
  const discovery = concurrencyProbe();
  const pushes = concurrencyProbe();
  const pushedSnapshots: Record<string, string[]>[] = [];

  const harness = (models: string[], delayMs: number) =>
    ({
      isInstalled: async () => true,
      listModels: () => discovery.track(() => sleep(delayMs).then(() => models)),
    }) as unknown as RemoteAgentService;

  const mutation = vi.fn((_ref: unknown, args: { availableModels: Record<string, string[]> }) =>
    pushes.track(async () => {
      pushedSnapshots.push(args.availableModels);
      await sleep(10);
      return null;
    })
  );

  // Catalog (server source of truth) already has fable 5.2 for claude-sdk.
  const catalogQuery = vi.fn(async (ref: unknown) => {
    if (ref === 'mock-claudeSdk-listModels') return NEW;
    throw new Error(`unexpected catalog query ${String(ref)}`);
  });

  const init: DaemonSessionInit = createMockDaemonSessionInit({
    client: { query: catalogQuery } as unknown as DaemonSessionInit['client'],
    backend: { mutation, query: vi.fn() },
    config: {
      machineId: 'test-machine-id',
      hostname: 'test-host',
      os: 'darwin',
      registeredAt: '2026-01-01T00:00:00Z',
      lastSyncedAt: '2026-01-01T00:00:00Z',
      availableHarnesses: [],
      harnessVersions: {},
    } as unknown as DaemonSessionInit['config'],
    // Catalog-backed harnesses discover locally as [] (stub); the catalog overlay supplies NEW.
    agentServices: new Map<string, RemoteAgentService>([
      ['claude-sdk', harness([], 1)],
      ['cursor-sdk', harness(CURSOR_DISCOVERED, 30)],
    ]),
    // Startup cache from the backend: stale Claude lists.
    lastPushedModels: { 'claude-sdk': OLD, 'cursor-sdk': CURSOR_CACHED },
    lastPushedHarnessFingerprint: null,
  });

  return { init, pushedSnapshots, discoveryProbe: discovery.probe, pushProbe: pushes.probe };
}

interface Gate<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

/** A promise plus its externally controlled settlement. */
function deferred<T>(): Gate<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** A discovery source that returns one canned result per read, in order. */
function sequencedSource(sequence: (string[] | Error)[]): RemoteAgentService {
  let call = 0;
  return {
    isInstalled: async () => true,
    listModels: async () => {
      const next = sequence[call++] ?? new Error('unexpected extra source read');
      if (next instanceof Error) throw next;
      return next;
    },
  } as unknown as RemoteAgentService;
}

function staticSource(models: string[]): RemoteAgentService {
  return {
    isInstalled: async () => true,
    listModels: async () => models,
  } as unknown as RemoteAgentService;
}

/**
 * A discovery source whose every read blocks until the test releases it, and
 * which records the peak number of in-flight reads. That makes "two cycles read
 * sources at the same time" observable after the fact — no sleeps, no timing
 * assumptions.
 */
function gatedSource() {
  const reads: Gate<string[]>[] = [];
  const state = { maxInFlight: 0 };
  let inFlight = 0;

  const service = {
    isInstalled: async () => true,
    listModels: () => {
      const read = deferred<string[]>();
      reads.push(read);
      inFlight += 1;
      state.maxInFlight = Math.max(state.maxInFlight, inFlight);
      return read.promise.finally(() => {
        inFlight -= 1;
      });
    },
  } as unknown as RemoteAgentService;

  return {
    service,
    state,
    /** Reads started and not yet released. */
    pending: () => reads.length,
    /** Release the oldest pending read with `models`. */
    releaseNext: (models: string[]) => {
      const read = reads.shift();
      if (!read) throw new Error('no pending source read to release');
      read.resolve(models);
    },
  };
}

/** One daemon layers object (shared Refs + locks) with substituted ports. */
function sessionLayers(args: {
  sources: Record<string, RemoteAgentService>;
  stored: Record<string, string[]> | null;
}) {
  const pushedSnapshots: Record<string, string[]>[] = [];
  const mutation = vi.fn(
    async (_ref: unknown, pushArgs: { availableModels: Record<string, string[]> }) => {
      pushedSnapshots.push(pushArgs.availableModels);
      return null;
    }
  );
  // Claude-only catalog: this harness is not under test, an empty answer is fine.
  const catalogQuery = vi.fn(async () => [] as string[]);

  const init: DaemonSessionInit = createMockDaemonSessionInit({
    client: { query: catalogQuery } as unknown as DaemonSessionInit['client'],
    backend: { mutation, query: vi.fn() } as unknown as DaemonSessionInit['backend'],
    config: {
      machineId: 'test-machine-id',
      hostname: 'test-host',
      os: 'darwin',
      registeredAt: '2026-01-01T00:00:00Z',
      lastSyncedAt: '2026-01-01T00:00:00Z',
      availableHarnesses: ['codex-sdk'],
      harnessVersions: {},
    } as unknown as DaemonSessionInit['config'],
    agentServices: new Map<string, RemoteAgentService>(Object.entries(args.sources)),
    lastPushedModels: args.stored,
    lastPushedHarnessFingerprint: null,
  });

  return { layers: daemonSessionToLayers(init), pushedSnapshots, catalogQuery };
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('startBackgroundModelDiscoveryEffect — concurrent harness pushes', () => {
  it('keeps every harness update in the last pushed snapshot (no lost update)', async () => {
    const { init, pushedSnapshots, pushProbe } = setup();

    await Effect.runPromise(
      startBackgroundModelDiscoveryEffect.pipe(Effect.provide(daemonSessionToLayers(init)))
    );

    expect(pushedSnapshots.at(-1)).toEqual(EXPECTED_FINAL);
    expect(pushProbe.max).toBe(1);
  });

  it('still discovers all harnesses concurrently', async () => {
    const { init, discoveryProbe } = setup();

    await Effect.runPromise(
      startBackgroundModelDiscoveryEffect.pipe(Effect.provide(daemonSessionToLayers(init)))
    );

    expect(discoveryProbe.max).toBe(2);
  });
});

describe('refreshModelsEffect — shares state and lock with background discovery', () => {
  it('never pushes concurrently with background discovery on the same daemon layers', async () => {
    const { init, pushedSnapshots, pushProbe } = setup();
    const layers = daemonSessionToLayers(init);

    // Same shape as production: separate runs (runFork / runPromise) providing one layers object.
    await Promise.all([
      Effect.runPromise(startBackgroundModelDiscoveryEffect.pipe(Effect.provide(layers))),
      Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers))),
    ]);

    expect(pushProbe.max).toBe(1);
    expect(pushedSnapshots.at(-1)).toEqual(EXPECTED_FINAL);
  });

  it('sees what background discovery pushed, so an unchanged manual refresh is skipped', async () => {
    const { init, pushedSnapshots } = setup();
    const layers = daemonSessionToLayers(init);

    await Effect.runPromise(startBackgroundModelDiscoveryEffect.pipe(Effect.provide(layers)));
    const pushesAfterBackground = pushedSnapshots.length;
    const outcome = await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));

    expect(outcome).toEqual({ kind: 'skipped_no_changes' });
    expect(pushedSnapshots.length).toBe(pushesAfterBackground);
  });
});

describe('discovery-cycle ordering', () => {
  it('a manual cycle waits for the in-flight background cycle and its newer result is the final push', async () => {
    const codex = gatedSource();
    const { layers, pushedSnapshots } = sessionLayers({
      sources: { 'codex-sdk': codex.service },
      stored: { 'codex-sdk': STORED_CODEX },
    });

    const background = Effect.runPromise(
      startBackgroundModelDiscoveryEffect.pipe(Effect.provide(layers))
    );
    await vi.waitFor(() => expect(codex.pending()).toBe(1));

    const manual = Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));

    // Release the background read: the background cycle finishes its commit and
    // frees the cycle lock, and only then may the manual cycle read the source.
    codex.releaseNext(OLDER_CODEX);
    await background;
    await vi.waitFor(() => expect(codex.pending()).toBe(1));
    codex.releaseNext(NEWER_CODEX);
    await manual;

    expect(codex.state.maxInFlight).toBe(1);
    expect(pushedSnapshots.at(-1)?.['codex-sdk']).toEqual(NEWER_CODEX);
  });

  it('a manual cycle cannot even fetch its catalog while the background cycle holds the lock', async () => {
    const codex = gatedSource();
    const { layers, pushedSnapshots, catalogQuery } = sessionLayers({
      sources: { 'codex-sdk': codex.service },
      stored: { 'codex-sdk': STORED_CODEX },
    });

    const background = Effect.runPromise(
      startBackgroundModelDiscoveryEffect.pipe(Effect.provide(layers))
    );
    await vi.waitFor(() => expect(codex.pending()).toBe(1));
    // The background cycle fetched the catalog once and now blocks on its read.
    expect(catalogQuery).toHaveBeenCalledTimes(1);

    let forkedReady = false;
    let releaseManual!: () => void;
    const holdManual = new Promise<void>((resolve) => {
      releaseManual = resolve;
    });

    const forked = Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkDetach(refreshModelsEffect);
        // One scheduler turn: a lock-free manual cycle reaches its catalog
        // query; a locked one can only suspend on the cycle semaphore.
        yield* Effect.yieldNow;
        const catalogCallsWhileBackgroundRuns = catalogQuery.mock.calls.length;
        forkedReady = true;
        yield* Effect.promise(() => holdManual);
        const outcome = yield* Fiber.join(fiber);
        return { catalogCallsWhileBackgroundRuns, outcome };
      }).pipe(Effect.provide(layers))
    );
    await vi.waitFor(() => expect(forkedReady).toBe(true));

    codex.releaseNext(OLDER_CODEX);
    await background;
    await vi.waitFor(() => expect(codex.pending()).toBe(1));
    codex.releaseNext(NEWER_CODEX);
    releaseManual();

    const { catalogCallsWhileBackgroundRuns, outcome } = await forked;
    expect(catalogCallsWhileBackgroundRuns).toBe(1);
    expect(outcome.kind).toBe('pushed');
    expect(codex.state.maxInFlight).toBe(1);
    expect(pushedSnapshots.at(-1)?.['codex-sdk']).toEqual(NEWER_CODEX);
  });

  it('a second manual cycle waits for the first and its newer result is the final push', async () => {
    const codex = gatedSource();
    const { layers, pushedSnapshots } = sessionLayers({
      sources: { 'codex-sdk': codex.service },
      stored: { 'codex-sdk': STORED_CODEX },
    });

    const first = Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));
    await vi.waitFor(() => expect(codex.pending()).toBe(1));
    const second = Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));

    codex.releaseNext(OLDER_CODEX);
    await first;
    await vi.waitFor(() => expect(codex.pending()).toBe(1));
    codex.releaseNext(NEWER_CODEX);
    await second;

    expect(codex.state.maxInFlight).toBe(1);
    expect(pushedSnapshots.map((snapshot) => snapshot['codex-sdk'])).toEqual([
      OLDER_CODEX,
      NEWER_CODEX,
    ]);
  });

  it('a failed cycle releases the permit and does not advance committed state', async () => {
    const { layers, pushedSnapshots } = sessionLayers({
      sources: {
        'codex-sdk': sequencedSource([new Error('codex models read failed'), NEWER_CODEX]),
      },
      stored: { 'codex-sdk': STORED_CODEX },
    });

    const failed = await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));
    expect(failed.kind).toBe('failed');
    expect(pushedSnapshots).toHaveLength(0);

    // The permit is free again and the committed snapshot is untouched, so the
    // next cycle runs its own read and pushes its own newer result.
    const next = await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));
    expect(next.kind).toBe('pushed');
    expect(pushedSnapshots.at(-1)?.['codex-sdk']).toEqual(NEWER_CODEX);
  });

  it('keeps the cached Codex entry when a background read is empty while another harness commits', async () => {
    const { layers, pushedSnapshots } = sessionLayers({
      sources: { 'codex-sdk': staticSource([]), 'cursor-sdk': staticSource(CURSOR_DISCOVERED) },
      stored: { 'codex-sdk': STORED_CODEX, 'cursor-sdk': CURSOR_CACHED },
    });

    await Effect.runPromise(startBackgroundModelDiscoveryEffect.pipe(Effect.provide(layers)));

    expect(pushedSnapshots.at(-1)?.['codex-sdk']).toEqual(STORED_CODEX);
    expect(pushedSnapshots.at(-1)?.['cursor-sdk']).toEqual(CURSOR_DISCOVERED);
  });
});
