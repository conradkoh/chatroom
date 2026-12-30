/**
 * Model refresh — server catalog fetch, overlay, and refresh policy.
 *
 * Pure catalog/overlay units at the top; refresh-driven cases below drive the
 * real `refreshModelsEffect` / `startBackgroundModelDiscoveryEffect` through
 * `daemonSessionToLayers`, substituting only ports (Convex client, backend
 * mutation, machine registration, harness services).
 */

import { Effect } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  applyCatalogOverlay,
  fetchHarnessCatalog,
  ModelRefreshEnv,
  refreshModelsEffect,
  startBackgroundModelDiscoveryEffect,
} from './refresh-models.js';
import type { GatewayModelCatalogPort } from './refresh-models.js';
import type * as MachineModule from '../../../infrastructure/machine/index.js';
import { createHarnessCatalogPort } from '../../entry/bridge/models-refresh-bridge.js';
import { daemonSessionToLayers } from '../../entry/daemon-layers.js';
import type { DaemonSessionInit } from '../../entry/daemon-types.js';
import { createMockDaemonSessionInit } from '../../entry/testing/index.js';
import type { RemoteAgentService } from '../../infrastructure/local/harness/services/remote-agent-service.js';

vi.mock('../../../api.js', () => ({
  api: {
    machines: { refreshCapabilities: 'mock-refreshCapabilities' },
    harnesses: {
      codexSdk: { listModels: 'mock-codexSdk-listModels' },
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
    availableHarnesses: ['codex-sdk'],
    harnessVersions: {},
  }),
}));

const SESSION_ID = 'session-1';
const CODEX_CATALOG_REF = 'mock-codexSdk-listModels';
const CLAUDE_CATALOG_REF = 'mock-claudeSdk-listModels';

/** Frozen stored snapshot: the pre-fix list the picker reads today. */
const STORED_CODEX_MODELS = [
  'openai/gpt-6.1-sol',
  'openai/gpt-6.1-sol[reasoning=none]',
  'openai/gpt-5.4-mini',
];

/** Frozen discovered snapshot: includes a synthetic not-yet-released id. */
const DISCOVERED_CODEX_MODELS = [
  'openai/gpt-6.2-sol',
  'openai/gpt-6.2-sol[reasoning=none]',
  'openai/gpt-6.2-sol[reasoning=high]',
  'openai/gpt-6.2-astra',
  'openai/gpt-6.2-astra[reasoning=none]',
  'openai/gpt-7-orion',
  'openai/gpt-7-orion[reasoning=none]',
];

const EMPTY_CODEX_MESSAGE =
  'Codex model discovery returned no visible models. Check the local Codex login and daemon logs, then refresh again.';

/**
 * Client stub returning one canned result per call, in catalog order.
 * An Error entry rejects that call.
 */
function clientWith(sequence: (string[] | Error)[]) {
  const query = vi.fn();
  for (const result of sequence) {
    if (result instanceof Error) {
      query.mockRejectedValueOnce(result);
    } else {
      query.mockResolvedValueOnce(result);
    }
  }
  return { query };
}

/**
 * A harness stub that reads `discovered[harnessId]` at call time, so a test can
 * change the source between cycles while reusing one layers object (one
 * committed snapshot, one set of locks).
 */
function harness(
  discovered: Record<string, string[]>,
  harnessId: string,
  onListModels?: (harnessId: string) => void
): RemoteAgentService {
  return {
    isInstalled: async () => true,
    listModels: async () => {
      onListModels?.(harnessId);
      return discovered[harnessId] ?? [];
    },
  } as unknown as RemoteAgentService;
}

function baseConfig(): DaemonSessionInit['config'] {
  return {
    machineId: 'test-machine-id',
    hostname: 'test-host',
    os: 'darwin',
    registeredAt: '2026-01-01T00:00:00Z',
    lastSyncedAt: '2026-01-01T00:00:00Z',
    availableHarnesses: ['codex-sdk'],
    harnessVersions: {},
  } as unknown as DaemonSessionInit['config'];
}

/**
 * Build daemon layers for one scenario. Catalog refs are resolved by harness id;
 * querying the retired Codex ref fails loudly so tests prove it is never used.
 */
function setup(args: {
  discovered: Record<string, string[]>;
  catalog?: Record<string, string[]>;
  failingCatalog?: string[];
  stored?: Record<string, string[]> | null;
  mutate?: (
    pushArgs: { availableModels: Record<string, string[]> },
    call: number
  ) => Promise<unknown>;
  gateway?: GatewayModelCatalogPort;
  onListModels?: (harnessId: string) => void;
}) {
  const pushed: Record<string, string[]>[] = [];
  const failingCatalog = new Set(args.failingCatalog ?? []);

  const catalogQuery = vi.fn(async (ref: unknown) => {
    if (ref === CODEX_CATALOG_REF) {
      throw new Error('the Codex catalog endpoint must never be queried');
    }
    if (ref !== CLAUDE_CATALOG_REF) {
      throw new Error(`unexpected catalog query ${String(ref)}`);
    }
    if (failingCatalog.has('claude-sdk')) {
      throw new Error('catalog unavailable for claude-sdk');
    }
    return args.catalog?.['claude-sdk'] ?? [];
  });

  let mutationCall = 0;
  const mutation = vi.fn(
    async (_ref: unknown, pushArgs: { availableModels: Record<string, string[]> }) => {
      mutationCall++;
      if (args.mutate) return args.mutate(pushArgs, mutationCall);
      pushed.push(pushArgs.availableModels);
      return null;
    }
  );

  const init = createMockDaemonSessionInit({
    client: { query: catalogQuery } as unknown as DaemonSessionInit['client'],
    backend: {
      mutation,
      query: vi.fn(),
    } as unknown as DaemonSessionInit['backend'],
    config: baseConfig(),
    agentServices: new Map<string, RemoteAgentService>(
      Object.keys(args.discovered).map((id) => [
        id,
        harness(args.discovered, id, args.onListModels),
      ])
    ),
    lastPushedModels: args.stored ?? null,
    lastPushedHarnessFingerprint: null,
  });

  return {
    init,
    layers: daemonSessionToLayers(init, args.gateway ? { gateway: args.gateway } : undefined),
    pushed,
    catalogQuery,
    mutation,
  };
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('fetchHarnessCatalog', () => {
  it('fetches the Claude catalog only — no Codex query', async () => {
    const client = clientWith([['anthropic/claude-sonnet-5-5']]);

    const catalog = await fetchHarnessCatalog(createHarnessCatalogPort(client, SESSION_ID));

    expect(catalog).toEqual({ 'claude-sdk': ['anthropic/claude-sonnet-5-5'] });
    expect(client.query).toHaveBeenCalledTimes(1);
    expect(client.query).toHaveBeenCalledWith(CLAUDE_CATALOG_REF, { sessionId: SESSION_ID });
    expect(client.query).not.toHaveBeenCalledWith(CODEX_CATALOG_REF, expect.anything());
  });

  it('skips a harness whose query fails, logging a warning that names it', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const client = clientWith([new Error('backend down')]);

    const catalog = await fetchHarnessCatalog(createHarnessCatalogPort(client, SESSION_ID));

    expect(catalog).toEqual({});
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('claude-sdk'));
  });
});

describe('applyCatalogOverlay', () => {
  /** The local-discovery-only harness set the refresh composition supplies. */
  const localDiscoveryOnly = new Set(['codex-sdk']);

  it('replaces Claude and leaves non-catalog harnesses untouched', () => {
    const discovered: Record<string, string[]> = {
      'claude-sdk': [],
      'cursor-sdk': ['cursor/c1'],
    };

    applyCatalogOverlay(
      discovered,
      { 'claude-sdk': ['anthropic/claude-sonnet-5-5'] },
      localDiscoveryOnly
    );

    expect(discovered).toEqual({
      'claude-sdk': ['anthropic/claude-sonnet-5-5'],
      'cursor-sdk': ['cursor/c1'],
    });
  });

  it('never lets a supplied Codex entry replace local discovery', () => {
    const stale: Record<string, string[]> = { 'codex-sdk': ['openai/gpt-6.1-sol'] };
    expect(
      applyCatalogOverlay({ 'codex-sdk': DISCOVERED_CODEX_MODELS }, stale, localDiscoveryOnly)[
        'codex-sdk'
      ]
    ).toEqual(DISCOVERED_CODEX_MODELS);

    const empty: Record<string, string[]> = { 'codex-sdk': [] };
    expect(
      applyCatalogOverlay({ 'codex-sdk': DISCOVERED_CODEX_MODELS }, empty, localDiscoveryOnly)[
        'codex-sdk'
      ]
    ).toEqual(DISCOVERED_CODEX_MODELS);
  });
});

describe('refreshModelsEffect — session config', () => {
  it('returns noop when session.config is null (session injected from DaemonSessionService)', async () => {
    const layers = daemonSessionToLayers(createMockDaemonSessionInit({ config: null }));

    const outcome = await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));

    expect(outcome).toEqual({ kind: 'noop' });
  });

  it('leaves the gateway port absent when daemonSessionToLayers is called without options', async () => {
    const layers = daemonSessionToLayers(createMockDaemonSessionInit({ config: null }));
    const env = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* ModelRefreshEnv;
      }).pipe(Effect.provide(layers))
    );

    expect(env.gateway).toBeUndefined();
    expect('gateway' in env).toBe(false);
  });
});

describe('refreshModelsEffect — manual refresh policy', () => {
  it('fails without pushing when installed Codex reports no models, preserving the stored snapshot', async () => {
    const discovered: Record<string, string[]> = { 'codex-sdk': [] };
    const { layers, pushed } = setup({
      discovered,
      stored: { 'codex-sdk': STORED_CODEX_MODELS },
    });

    const outcome = await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));

    expect(outcome).toEqual({ kind: 'failed', message: EMPTY_CODEX_MESSAGE });
    expect(pushed).toHaveLength(0);

    // Same layers, same committed state: the source now reports exactly what was
    // stored. A snapshot mutated by the failed cycle would push here; retention skips.
    discovered['codex-sdk'] = STORED_CODEX_MODELS;
    const retained = await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));

    expect(retained).toEqual({ kind: 'skipped_no_changes' });
    expect(pushed).toHaveLength(0);
  });

  it('replaces the snapshot on success, dropping phantom ids and ignoring a stale catalog', async () => {
    const { layers, pushed } = setup({
      discovered: { 'codex-sdk': DISCOVERED_CODEX_MODELS },
      catalog: { 'codex-sdk': ['openai/gpt-6.1-sol'] },
      stored: { 'codex-sdk': STORED_CODEX_MODELS },
    });

    const outcome = await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));

    expect(outcome.kind).toBe('pushed');
    expect(pushed.at(-1)?.['codex-sdk']).toEqual(DISCOVERED_CODEX_MODELS);
    expect(pushed.at(-1)?.['codex-sdk']).toContain('openai/gpt-7-orion');
    expect(pushed.at(-1)?.['codex-sdk']).not.toContain('openai/gpt-5.4-mini');
  });

  it('skips and does not push when the discovered set is unchanged', async () => {
    const { layers, pushed } = setup({
      discovered: { 'codex-sdk': STORED_CODEX_MODELS },
      stored: { 'codex-sdk': STORED_CODEX_MODELS },
    });

    const outcome = await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));

    expect(outcome).toEqual({ kind: 'skipped_no_changes' });
    expect(pushed).toHaveLength(0);
  });

  it('calls the gateway refresh before harness discovery on a manual refresh', async () => {
    const order: string[] = [];
    const gateway: GatewayModelCatalogPort = {
      refreshModelCatalog: vi.fn(async () => {
        order.push('gateway');
      }),
    };
    const { layers, pushed } = setup({
      discovered: { 'codex-sdk': DISCOVERED_CODEX_MODELS },
      stored: { 'codex-sdk': STORED_CODEX_MODELS },
      gateway,
      onListModels: (harnessId) => order.push(`list:${harnessId}`),
    });

    const outcome = await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));

    expect(outcome.kind).toBe('pushed');
    expect(gateway.refreshModelCatalog).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['gateway', 'list:codex-sdk']);
    expect(pushed.at(-1)?.['codex-sdk']).toEqual(DISCOVERED_CODEX_MODELS);
  });

  it('logs a gateway refresh failure and still discovers and pushes harness models', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const gateway: GatewayModelCatalogPort = {
      refreshModelCatalog: vi.fn(async () => {
        throw new Error('gateway down');
      }),
    };
    const { layers, pushed } = setup({
      discovered: { 'codex-sdk': DISCOVERED_CODEX_MODELS },
      stored: { 'codex-sdk': STORED_CODEX_MODELS },
      gateway,
    });

    const outcome = await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));

    expect(outcome.kind).toBe('pushed');
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('AI Gateway model catalog refresh failed: gateway down')
    );
    expect(pushed.at(-1)?.['codex-sdk']).toEqual(DISCOVERED_CODEX_MODELS);
  });

  it('retries and pushes after a failed backend mutation', async () => {
    const { layers, pushed } = setup({
      discovered: { 'codex-sdk': DISCOVERED_CODEX_MODELS },
      stored: { 'codex-sdk': STORED_CODEX_MODELS },
      mutate: async (pushArgs, call) => {
        if (call === 1) throw new Error('backend down');
        pushed.push(pushArgs.availableModels);
        return null;
      },
    });

    const first = await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));
    expect(first.kind).toBe('failed');
    expect(pushed).toHaveLength(0);

    const second = await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));
    expect(second.kind).toBe('pushed');
    expect(pushed.at(-1)?.['codex-sdk']).toEqual(DISCOVERED_CODEX_MODELS);
  });
});

describe('startBackgroundModelDiscoveryEffect — per-harness policy', () => {
  it('keeps the stored Codex entry on an empty read while another harness still updates', async () => {
    const { layers, pushed } = setup({
      discovered: { 'codex-sdk': [], 'cursor-sdk': ['cursor/c1', 'cursor/c2'] },
      stored: {
        'codex-sdk': STORED_CODEX_MODELS,
        'cursor-sdk': ['cursor/c1'],
      },
    });

    await Effect.runPromise(startBackgroundModelDiscoveryEffect.pipe(Effect.provide(layers)));

    const last = pushed.at(-1);
    expect(last?.['codex-sdk']).toEqual(STORED_CODEX_MODELS);
    expect(last?.['cursor-sdk']).toEqual(['cursor/c1', 'cursor/c2']);
  });

  it('replaces the stored Codex entry on a valid read', async () => {
    const { layers, pushed } = setup({
      discovered: { 'codex-sdk': DISCOVERED_CODEX_MODELS },
      stored: { 'codex-sdk': STORED_CODEX_MODELS },
    });

    await Effect.runPromise(startBackgroundModelDiscoveryEffect.pipe(Effect.provide(layers)));

    expect(pushed.at(-1)?.['codex-sdk']).toEqual(DISCOVERED_CODEX_MODELS);
    expect(pushed.at(-1)?.['codex-sdk']).not.toContain('openai/gpt-5.4-mini');
  });

  it('does not call the gateway refresh from background discovery', async () => {
    const gateway: GatewayModelCatalogPort = {
      refreshModelCatalog: vi.fn(async () => undefined),
    };
    const { layers, pushed } = setup({
      discovered: { 'codex-sdk': DISCOVERED_CODEX_MODELS },
      stored: { 'codex-sdk': STORED_CODEX_MODELS },
      gateway,
    });

    await Effect.runPromise(startBackgroundModelDiscoveryEffect.pipe(Effect.provide(layers)));

    expect(gateway.refreshModelCatalog).not.toHaveBeenCalled();
    expect(pushed.at(-1)?.['codex-sdk']).toEqual(DISCOVERED_CODEX_MODELS);
  });
});
