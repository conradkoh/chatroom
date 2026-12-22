/**
 * Regression: a `codex-sdk` refresh must surface newly released Codex models.
 *
 * Reported bug: pressing the harness refresh button in the chatroom UI does not
 * make newly released Codex models (GPT-6.2 family) appear in the `codex-sdk`
 * model picker.
 *
 * This file drives the real refresh pipeline (`refreshModelsEffect`, which is what
 * the `daemon.refreshCapabilities` command runs) and asserts on the *pushed*
 * `availableModels` — i.e. the payload the backend stores and `getMachineModels`
 * serves to the model picker. It substitutes only ports: the Convex client, the
 * generated api refs, machine registration, and the harness services.
 *
 * Codex models are discovered on the machine, so the server catalog for
 * `codex-sdk` is never fetched and can never win. The overlay guard itself is
 * unit-tested in models-refresh.test.ts (`applyCatalogOverlay`); here we prove
 * the refresh path never even asks for the Codex catalog.
 */

import { Effect } from 'effect';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { refreshModelsEffect } from './refresh-models.js';
import type * as MachineModule from '../../../infrastructure/machine/index.js';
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

const CODEX_CATALOG_REF = 'mock-codexSdk-listModels';
const CLAUDE_CATALOG_REF = 'mock-claudeSdk-listModels';
const CLAUDE_CATALOG = ['anthropic/claude-sonnet-5-5'];

/** What the backend stored before the fix — the state the picker reads today. */
const STORED_CODEX_MODELS = [
  'openai/gpt-6.1-sol',
  'openai/gpt-6.1-sol[reasoning=none]',
  'openai/gpt-5.4-mini',
];

/** What the machine's Codex CLI reports now: released and not-yet-released ids. */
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

/** Drives one manual refresh: catalog query + local discovery + the push. */
async function runRefresh(args: {
  /** Harness → what the daemon discovers locally. */
  discovered: Record<string, string[]>;
  /** Harness → what `api.harnesses.<harness>.listModels` would return. */
  catalog?: Record<string, string[]>;
  /** Harness whose catalog query rejects (backend hiccup). */
  failing?: string[];
  storedCodexModels: string[];
  mutate?: (
    pushArgs: { availableModels: Record<string, string[]> },
    call: number
  ) => Promise<unknown>;
}) {
  const pushed: Record<string, string[]>[] = [];

  const harness = (models: string[]) =>
    ({
      isInstalled: async () => true,
      listModels: async () => models,
    }) as unknown as RemoteAgentService;

  const failing = new Set(args.failing ?? []);
  const catalogQuery = vi.fn(async (ref: unknown) => {
    if (ref === CODEX_CATALOG_REF) {
      // A pre-fix daemon would query this. The fixed daemon never does.
      return args.catalog?.['codex-sdk'] ?? [];
    }
    if (ref === CLAUDE_CATALOG_REF) {
      if (failing.has('claude-sdk')) throw new Error('catalog unavailable for claude-sdk');
      return args.catalog?.['claude-sdk'] ?? CLAUDE_CATALOG;
    }
    throw new Error(`unexpected catalog query ${String(ref)}`);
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

  const init: DaemonSessionInit = createMockDaemonSessionInit({
    client: { query: catalogQuery } as unknown as DaemonSessionInit['client'],
    backend: {
      mutation,
      query: vi.fn(),
    } as unknown as DaemonSessionInit['backend'],
    config: {
      machineId: 'test-machine-id',
      hostname: 'test-host',
      os: 'darwin',
      registeredAt: '2026-01-01T00:00:00Z',
      lastSyncedAt: '2026-01-01T00:00:00Z',
      availableHarnesses: ['codex-sdk'],
      harnessVersions: {},
    } as unknown as DaemonSessionInit['config'],
    agentServices: new Map<string, RemoteAgentService>(
      Object.entries(args.discovered).map(([id, models]) => [id, harness(models)])
    ),
    lastPushedModels: { 'codex-sdk': args.storedCodexModels },
    lastPushedHarnessFingerprint: null,
  });

  const layers = daemonSessionToLayers(init);
  const outcome = await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));

  return { outcome, pushed, catalogQuery, layers };
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('codex-sdk refresh surfaces newly released and future models', () => {
  it('surfaces newly released and future Codex models after a refresh', async () => {
    const { outcome, pushed } = await runRefresh({
      discovered: { 'codex-sdk': DISCOVERED_CODEX_MODELS },
      catalog: { 'codex-sdk': ['openai/gpt-6.1-sol'], 'claude-sdk': CLAUDE_CATALOG },
      storedCodexModels: STORED_CODEX_MODELS,
    });

    expect(outcome.kind).toBe('pushed');
    expect(pushed.at(-1)?.['codex-sdk']).toEqual(DISCOVERED_CODEX_MODELS);
    expect(pushed.at(-1)?.['codex-sdk']).toContain('openai/gpt-6.2-sol');
    expect(pushed.at(-1)?.['codex-sdk']).toContain('openai/gpt-7-orion');
    expect(pushed.at(-1)?.['codex-sdk']).not.toContain('openai/gpt-5.4-mini');
  });

  it('never queries the Codex catalog endpoint', async () => {
    const { catalogQuery } = await runRefresh({
      discovered: { 'codex-sdk': DISCOVERED_CODEX_MODELS },
      catalog: { 'codex-sdk': ['openai/gpt-6.1-sol'], 'claude-sdk': CLAUDE_CATALOG },
      storedCodexModels: STORED_CODEX_MODELS,
    });

    expect(catalogQuery).toHaveBeenCalledWith(CLAUDE_CATALOG_REF, expect.anything());
    expect(catalogQuery).not.toHaveBeenCalledWith(CODEX_CATALOG_REF, expect.anything());
  });

  it('reports failure and preserves the stored snapshot when local discovery yields nothing', async () => {
    const { outcome, pushed } = await runRefresh({
      discovered: { 'codex-sdk': [] },
      catalog: { 'claude-sdk': CLAUDE_CATALOG },
      storedCodexModels: STORED_CODEX_MODELS,
    });

    expect(outcome).toEqual({ kind: 'failed', message: EMPTY_CODEX_MESSAGE });
    expect(pushed).toHaveLength(0);
  });

  it('retries the push after a failed mutation', async () => {
    const pushed: Record<string, string[]>[] = [];
    const { outcome, layers } = await runRefresh({
      discovered: { 'codex-sdk': DISCOVERED_CODEX_MODELS },
      storedCodexModels: STORED_CODEX_MODELS,
      mutate: async (pushArgs, call) => {
        if (call === 1) throw new Error('backend down');
        pushed.push(pushArgs.availableModels);
        return null;
      },
    });

    expect(outcome.kind).toBe('failed');
    expect(pushed).toHaveLength(0);

    const retry = await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));
    expect(retry.kind).toBe('pushed');
    expect(pushed.at(-1)?.['codex-sdk']).toEqual(DISCOVERED_CODEX_MODELS);
  });

  it('carries the post-guard model counts from the mutation result', async () => {
    // 61 is a count local discovery cannot produce (7 models were discovered),
    // so this fails if the daemon ever reports its own payload's length instead
    // of the backend's post-write-policy count.
    const { outcome } = await runRefresh({
      discovered: { 'codex-sdk': DISCOVERED_CODEX_MODELS },
      storedCodexModels: STORED_CODEX_MODELS,
      mutate: async () => ({ modelCounts: { 'codex-sdk': 61 } }),
    });

    expect(outcome.kind).toBe('pushed');
    expect(outcome).toMatchObject({ kind: 'pushed', modelCounts: { 'codex-sdk': 61 } });
  });

  it('still reports pushed with no counts when an old backend returns nothing', async () => {
    const { outcome } = await runRefresh({
      discovered: { 'codex-sdk': DISCOVERED_CODEX_MODELS },
      storedCodexModels: STORED_CODEX_MODELS,
      mutate: async () => undefined,
    });

    expect(outcome.kind).toBe('pushed');
    expect(outcome).not.toHaveProperty('modelCounts', { 'codex-sdk': 61 });
    expect('modelCounts' in outcome ? outcome.modelCounts : undefined).toBeUndefined();
  });
});
