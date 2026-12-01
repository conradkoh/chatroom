/**
 * Model refresh — precedence, ordering and concurrency through real layers.
 *
 * Drives startBackgroundModelDiscoveryEffect / refreshModelsEffect through the
 * real daemon layers (daemonSessionToLayers). Substitutes only the ports:
 * backend mutation, catalog query client, harness services, generated api refs,
 * and machine registration. Ordering claims use deferred barriers, not sleeps.
 */

import { Effect } from 'effect';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { daemonSessionToLayers } from './daemon-layers.js';
import type { DaemonSessionInit } from './daemon-types.js';
import { refreshModelsEffect, startBackgroundModelDiscoveryEffect } from './models-refresh.js';
import { createMockDaemonSessionInit } from './testing/index.js';
import type * as MachineModule from '../../infrastructure/machine/index.js';
import type { RemoteAgentService } from '../infrastructure/local/harness/services/remote-agent-service.js';

vi.mock('../../api.js', () => ({
  api: {
    machines: { refreshCapabilities: 'mock-refreshCapabilities' },
    harnesses: {
      codexSdk: { listModels: 'mock-codexSdk-listModels' },
      claudeSdk: { listModels: 'mock-claudeSdk-listModels' },
    },
  },
}));

vi.mock('../../infrastructure/machine/index.js', async (importOriginal) => ({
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

const CLAUDE_OLD = ['anthropic/claude-fable-5-1'];
const CLAUDE_NEW = ['anthropic/claude-fable-5-2', 'anthropic/claude-fable-5-1'];
const CURSOR_CACHED = ['cursor/c1'];
const CURSOR_DISCOVERED = ['cursor/c1', 'cursor/c2'];
const CODEX_OLD = ['openai/gpt-5.4-mini'];
const CODEX_FALLBACK = ['openai/gpt-5.6-terra'];
const CODEX_DISCOVERED = ['openai/future-codex', 'openai/future-codex[reasoning=high]'];

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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

interface HarnessOptions {
  installed?: boolean;
  listModels: () => Promise<string[]>;
}

interface SetupOptions {
  /** Harness services present on the machine, in discovery order. */
  harnesses?: Record<string, HarnessOptions>;
  catalog?: { codex?: string[]; claude?: string[] };
  lastPushedModels?: Record<string, string[]> | null;
  /** Override the backend push (e.g. to fail the first attempt). */
  mutation?: (args: { availableModels: Record<string, string[]> }) => Promise<unknown>;
}

function setup(options: SetupOptions = {}) {
  const discovery = concurrencyProbe();
  const pushes = concurrencyProbe();
  const pushedSnapshots: Record<string, string[]>[] = [];
  const discoveryStarts: string[] = [];
  const discoveryFinished: string[] = [];

  const harnessEntries = options.harnesses ?? {
    'claude-sdk': { listModels: async () => [] },
    'cursor-sdk': { listModels: async () => CURSOR_DISCOVERED },
  };

  const services = new Map<string, RemoteAgentService>(
    Object.entries(harnessEntries).map(([name, harness]) => [
      name,
      {
        isInstalled: async () => harness.installed ?? true,
        listModels: () =>
          discovery.track(async () => {
            discoveryStarts.push(name);
            try {
              return await harness.listModels();
            } finally {
              discoveryFinished.push(name);
            }
          }),
      } as unknown as RemoteAgentService,
    ])
  );

  const mutation = vi.fn((_ref: unknown, args: { availableModels: Record<string, string[]> }) =>
    pushes.track(async () => {
      if (options.mutation) return options.mutation(args);
      pushedSnapshots.push(args.availableModels);
      await sleep(5);
      return null;
    })
  );

  const catalogQuery = vi.fn(async (ref: unknown) => {
    if (ref === 'mock-claudeSdk-listModels') {
      if (options.catalog) {
        if (!('claude' in options.catalog)) throw new Error('claude catalog unavailable');
        return options.catalog.claude;
      }
      return CLAUDE_NEW;
    }
    if (ref === 'mock-codexSdk-listModels') {
      if (options.catalog) {
        if (!('codex' in options.catalog)) throw new Error('codex catalog unavailable');
        return options.catalog.codex;
      }
      return CODEX_FALLBACK;
    }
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
    agentServices: services,
    lastPushedModels:
      options.lastPushedModels === undefined
        ? { 'claude-sdk': CLAUDE_OLD, 'cursor-sdk': CURSOR_CACHED }
        : options.lastPushedModels,
    lastPushedHarnessFingerprint: null,
  });

  return {
    init,
    pushedSnapshots,
    discoveryStarts,
    discoveryFinished,
    discoveryProbe: discovery.probe,
    pushProbe: pushes.probe,
    mutation,
  };
}

function layersFor(init: DaemonSessionInit) {
  return daemonSessionToLayers(init);
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await sleep(5);
  }
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

// ─── Existing whole-map concurrency guarantees ───────────────────────────────

describe('startBackgroundModelDiscoveryEffect — concurrent harness pushes', () => {
  it('keeps every harness update in the last pushed snapshot (no lost update)', async () => {
    const { init, pushedSnapshots, pushProbe } = setup();

    await Effect.runPromise(
      startBackgroundModelDiscoveryEffect.pipe(Effect.provide(layersFor(init)))
    );

    expect(pushedSnapshots.at(-1)).toEqual({
      'claude-sdk': CLAUDE_NEW,
      'cursor-sdk': CURSOR_DISCOVERED,
    });
    expect(pushProbe.max).toBe(1);
  });

  it('still discovers all harnesses concurrently', async () => {
    const { init, discoveryProbe } = setup();

    await Effect.runPromise(
      startBackgroundModelDiscoveryEffect.pipe(Effect.provide(layersFor(init)))
    );

    expect(discoveryProbe.max).toBe(2);
  });
});

describe('refreshModelsEffect — shares state and lock with background discovery', () => {
  it('never pushes concurrently with background discovery on the same daemon layers', async () => {
    const { init, pushedSnapshots, pushProbe } = setup();
    const layers = layersFor(init);

    await Promise.all([
      Effect.runPromise(startBackgroundModelDiscoveryEffect.pipe(Effect.provide(layers))),
      Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers))),
    ]);

    expect(pushProbe.max).toBe(1);
    expect(pushedSnapshots.at(-1)).toEqual({
      'claude-sdk': CLAUDE_NEW,
      'cursor-sdk': CURSOR_DISCOVERED,
    });
  });

  it('sees what background discovery pushed, so an unchanged manual refresh is skipped', async () => {
    const { init, pushedSnapshots } = setup();
    const layers = layersFor(init);

    await Effect.runPromise(startBackgroundModelDiscoveryEffect.pipe(Effect.provide(layers)));
    const pushesAfterBackground = pushedSnapshots.length;
    const outcome = await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));

    expect(outcome).toEqual({ kind: 'skipped_no_changes' });
    expect(pushedSnapshots.length).toBe(pushesAfterBackground);
  });
});

// ─── Codex precedence in both paths ──────────────────────────────────────────

describe('Codex model precedence — manual and startup agree', () => {
  it('replaces an old catalog fallback snapshot with runtime discovery in both paths', async () => {
    const manual = setup({
      harnesses: { 'codex-sdk': { listModels: async () => CODEX_DISCOVERED } },
      lastPushedModels: { 'codex-sdk': CODEX_FALLBACK },
      catalog: {},
    });
    const manualOutcome = await Effect.runPromise(
      refreshModelsEffect.pipe(Effect.provide(layersFor(manual.init)))
    );
    expect(manualOutcome.kind).toBe('pushed');
    expect(manual.pushedSnapshots.at(-1)).toEqual({ 'codex-sdk': CODEX_DISCOVERED });

    const startup = setup({
      harnesses: { 'codex-sdk': { listModels: async () => CODEX_DISCOVERED } },
      lastPushedModels: { 'codex-sdk': CODEX_FALLBACK },
      catalog: {},
    });
    await Effect.runPromise(
      startBackgroundModelDiscoveryEffect.pipe(Effect.provide(layersFor(startup.init)))
    );
    expect(startup.pushedSnapshots.at(-1)).toEqual({ 'codex-sdk': CODEX_DISCOVERED });
  });

  it('skips a model-only push when the discovered set is identical or reordered', async () => {
    const { init, pushedSnapshots } = setup({
      harnesses: { 'codex-sdk': { listModels: async () => ['openai/b', 'openai/a'] } },
      lastPushedModels: { 'codex-sdk': ['openai/a', 'openai/b'] },
      catalog: {},
    });
    const outcome = await Effect.runPromise(
      refreshModelsEffect.pipe(Effect.provide(layersFor(init)))
    );
    expect(outcome).toEqual({ kind: 'skipped_no_changes' });
    expect(pushedSnapshots).toEqual([]);
  });

  it('retains the previous Codex list when discovery is empty while another harness pushes', async () => {
    const { init, pushedSnapshots } = setup({
      harnesses: {
        'codex-sdk': { listModels: async () => [] },
        'cursor-sdk': { listModels: async () => CURSOR_DISCOVERED },
      },
      lastPushedModels: { 'codex-sdk': CODEX_OLD, 'cursor-sdk': CURSOR_CACHED },
      catalog: { codex: CODEX_FALLBACK },
    });
    const outcome = await Effect.runPromise(
      refreshModelsEffect.pipe(Effect.provide(layersFor(init)))
    );
    expect(outcome.kind).toBe('pushed');
    expect(pushedSnapshots.at(-1)).toEqual({
      'codex-sdk': CODEX_OLD,
      'cursor-sdk': CURSOR_DISCOVERED,
    });
  });

  it('retains the previous Codex list when discovery fails while another harness pushes', async () => {
    const { init, pushedSnapshots } = setup({
      harnesses: {
        'codex-sdk': {
          listModels: async () => {
            throw new Error('discovery failed');
          },
        },
        'cursor-sdk': { listModels: async () => CURSOR_DISCOVERED },
      },
      lastPushedModels: { 'codex-sdk': CODEX_OLD, 'cursor-sdk': CURSOR_CACHED },
      catalog: { codex: CODEX_FALLBACK },
    });
    const outcome = await Effect.runPromise(
      refreshModelsEffect.pipe(Effect.provide(layersFor(init)))
    );
    expect(outcome.kind).toBe('pushed');
    expect(pushedSnapshots.at(-1)).toEqual({
      'codex-sdk': CODEX_OLD,
      'cursor-sdk': CURSOR_DISCOVERED,
    });
  });

  it('uses the frozen fallback on a cold start in both paths', async () => {
    const manual = setup({
      harnesses: { 'codex-sdk': { listModels: async () => [] } },
      lastPushedModels: null,
      catalog: { codex: CODEX_FALLBACK },
    });
    await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layersFor(manual.init))));
    expect(manual.pushedSnapshots.at(-1)).toEqual({ 'codex-sdk': CODEX_FALLBACK });

    const startup = setup({
      harnesses: { 'codex-sdk': { listModels: async () => [] } },
      lastPushedModels: null,
      catalog: { codex: CODEX_FALLBACK },
    });
    await Effect.runPromise(
      startBackgroundModelDiscoveryEffect.pipe(Effect.provide(layersFor(startup.init)))
    );
    expect(startup.pushedSnapshots.at(-1)).toEqual({ 'codex-sdk': CODEX_FALLBACK });
  });

  it('removes an uninstalled Codex in both paths without catalog resurrection', async () => {
    const manual = setup({
      harnesses: { 'codex-sdk': { installed: false, listModels: async () => CODEX_DISCOVERED } },
      lastPushedModels: { 'codex-sdk': CODEX_OLD },
      catalog: { codex: CODEX_FALLBACK },
    });
    await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layersFor(manual.init))));
    expect(manual.pushedSnapshots.at(-1)).not.toHaveProperty('codex-sdk');

    const startup = setup({
      harnesses: { 'codex-sdk': { installed: false, listModels: async () => CODEX_DISCOVERED } },
      lastPushedModels: { 'codex-sdk': CODEX_OLD },
      catalog: { codex: CODEX_FALLBACK },
    });
    await Effect.runPromise(
      startBackgroundModelDiscoveryEffect.pipe(Effect.provide(layersFor(startup.init)))
    );
    expect(startup.pushedSnapshots.at(-1)).not.toHaveProperty('codex-sdk');
  });
});

// ─── Failure/retry ───────────────────────────────────────────────────────────

describe('refreshModelsEffect — failed publication', () => {
  it('leaves the previous snapshot intact and retries on the next refresh', async () => {
    let attempts = 0;
    const pushedSnapshots: Record<string, string[]>[] = [];
    const { init } = setup({
      harnesses: { 'codex-sdk': { listModels: async () => CODEX_DISCOVERED } },
      lastPushedModels: { 'codex-sdk': CODEX_OLD },
      catalog: {},
      mutation: async (args) => {
        attempts += 1;
        if (attempts === 1) throw new Error('backend down');
        pushedSnapshots.push(args.availableModels);
        return null;
      },
    });
    const layers = layersFor(init);

    const failed = await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));
    expect(failed.kind).toBe('failed');
    expect(pushedSnapshots).toEqual([]);

    const retried = await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));
    expect(retried.kind).toBe('pushed');
    expect(pushedSnapshots.at(-1)).toEqual({ 'codex-sdk': CODEX_DISCOVERED });
  });
});

// ─── Codex discovery-through-publication ordering ────────────────────────────

describe('Codex discovery serialization', () => {
  it('two manual refreshes: the second discovery waits for the first publication', async () => {
    const firstGate = deferred<string[]>();
    const secondGate = deferred<string[]>();
    let call = 0;
    const { init, pushedSnapshots, discoveryStarts } = setup({
      harnesses: {
        'codex-sdk': {
          listModels: () => {
            call += 1;
            return call === 1 ? firstGate.promise : secondGate.promise;
          },
        },
      },
      lastPushedModels: { 'codex-sdk': CODEX_OLD },
      catalog: {},
    });
    const layers = layersFor(init);

    const first = Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));
    await waitFor(() => discoveryStarts.length === 1);
    const second = Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));
    await sleep(20);
    expect(discoveryStarts.length).toBe(1);

    firstGate.resolve(['openai/first']);
    await first;
    await waitFor(() => discoveryStarts.length === 2);
    secondGate.resolve(['openai/second']);
    await second;

    // The queued newer success publishes last.
    expect(pushedSnapshots.at(-1)).toEqual({ 'codex-sdk': ['openai/second'] });
  });

  it('a queued newer failure retains the last successfully committed result', async () => {
    const firstGate = deferred<string[]>();
    const secondGate = deferred<string[]>();
    let call = 0;
    const { init, pushedSnapshots, discoveryStarts } = setup({
      harnesses: {
        'codex-sdk': {
          listModels: () => {
            call += 1;
            return call === 1 ? firstGate.promise : secondGate.promise;
          },
        },
      },
      lastPushedModels: { 'codex-sdk': CODEX_OLD },
      catalog: {},
    });
    const layers = layersFor(init);

    const first = Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));
    await waitFor(() => discoveryStarts.length === 1);
    const second = Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));
    await sleep(20);
    expect(discoveryStarts.length).toBe(1);

    firstGate.resolve(['openai/first']);
    await first;
    await waitFor(() => discoveryStarts.length === 2);
    secondGate.reject(new Error('newer discovery failed'));
    await second;

    expect(pushedSnapshots.at(-1)).toEqual({ 'codex-sdk': ['openai/first'] });
  });

  it('manual then background: background discovery waits for manual publication', async () => {
    const manualGate = deferred<string[]>();
    const backgroundGate = deferred<string[]>();
    let call = 0;
    const { init, pushedSnapshots, discoveryStarts } = setup({
      harnesses: {
        'codex-sdk': {
          listModels: () => {
            call += 1;
            return call === 1 ? manualGate.promise : backgroundGate.promise;
          },
        },
      },
      lastPushedModels: { 'codex-sdk': CODEX_OLD },
      catalog: {},
    });
    const layers = layersFor(init);

    const manual = Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));
    await waitFor(() => discoveryStarts.length === 1);
    const background = Effect.runPromise(
      startBackgroundModelDiscoveryEffect.pipe(Effect.provide(layers))
    );
    await sleep(20);
    expect(discoveryStarts.length).toBe(1);

    manualGate.resolve(['openai/manual']);
    await manual;
    await waitFor(() => discoveryStarts.length === 2);
    backgroundGate.resolve(['openai/background']);
    await background;

    expect(pushedSnapshots.at(-1)).toEqual({ 'codex-sdk': ['openai/background'] });
  });

  it('background then manual: manual discovery waits for background publication', async () => {
    const backgroundGate = deferred<string[]>();
    const manualGate = deferred<string[]>();
    let call = 0;
    const { init, pushedSnapshots, discoveryStarts } = setup({
      harnesses: {
        'codex-sdk': {
          listModels: () => {
            call += 1;
            return call === 1 ? backgroundGate.promise : manualGate.promise;
          },
        },
      },
      lastPushedModels: { 'codex-sdk': CODEX_OLD },
      catalog: {},
    });
    const layers = layersFor(init);

    const background = Effect.runPromise(
      startBackgroundModelDiscoveryEffect.pipe(Effect.provide(layers))
    );
    await waitFor(() => discoveryStarts.length === 1);
    const manual = Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));
    await sleep(20);
    expect(discoveryStarts.length).toBe(1);

    backgroundGate.resolve(['openai/background']);
    await background;
    await waitFor(() => discoveryStarts.length === 2);
    manualGate.resolve(['openai/manual']);
    await manual;

    expect(pushedSnapshots.at(-1)).toEqual({ 'codex-sdk': ['openai/manual'] });
  });

  it('lets other harness discovery overlap Codex while pushes stay serialized', async () => {
    const codexGate = deferred<string[]>();
    const { init, pushedSnapshots, discoveryFinished, pushProbe } = setup({
      harnesses: {
        'codex-sdk': { listModels: () => codexGate.promise },
        'cursor-sdk': { listModels: async () => CURSOR_DISCOVERED },
      },
      lastPushedModels: { 'codex-sdk': CODEX_OLD, 'cursor-sdk': CURSOR_CACHED },
    });

    const run = Effect.runPromise(
      startBackgroundModelDiscoveryEffect.pipe(Effect.provide(layersFor(init)))
    );
    let settled = false;
    void run.then(() => {
      settled = true;
    });
    await waitFor(() => discoveryFinished.includes('cursor-sdk'));
    // Cursor finished discovery while Codex is still blocked; the run waits.
    expect(settled).toBe(false);
    expect(discoveryFinished).not.toContain('codex-sdk');

    codexGate.resolve(CODEX_DISCOVERED);
    await run;

    expect(pushProbe.max).toBe(1);
    expect(pushedSnapshots.at(-1)).toEqual({
      'codex-sdk': CODEX_DISCOVERED,
      'cursor-sdk': CURSOR_DISCOVERED,
    });
  });
});
