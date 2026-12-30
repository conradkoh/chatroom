/**
 * End-to-end proof that one manual model refresh updates every
 * gateway-supporting harness from the live gateway catalog.
 *
 * Uses the real `createAIGateway` runtime, the real DeepSeek patch writer and
 * static definitions, the real Pi SDK `ModelRuntime`, and the real DeepSeek
 * catalog and route readers. Only the Convex client, machine registration, and
 * backend mutation are substituted.
 */

import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Effect } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';

import { refreshModelsEffect } from './refresh-models.js';
import type * as MachineModule from '../../../infrastructure/machine/index.js';
import { aiGatewayDeepseekPatchPath } from '../../ai-gateway/config/paths.js';
import { createAIGateway } from '../../ai-gateway/runtime/ai-gateway-runtime.js';
import { daemonSessionToLayers } from '../../entry/daemon-layers.js';
import type { DaemonSessionInit } from '../../entry/daemon-types.js';
import { createMockDaemonSessionInit } from '../../entry/testing/index.js';
import {
  getActiveAIGatewayOpencodeModels,
  getActiveAIGatewayRouting,
  setActiveAIGatewayRouting,
} from '../../infrastructure/local/harness/gateway-routing/active-routing.js';
import {
  getActivePiModelRuntimeOptions,
  type PiGatewayModelDefinition,
} from '../../infrastructure/local/harness/gateway-routing/pi-routing.js';
import {
  listDeepseekModelIds,
  resolveDeepseekRoute,
} from '../../infrastructure/local/harness/services/deepseek-sdk/deepseek-model-catalog.js';
import {
  expandGatewayProviderCatalog,
  type OpencodeProviderModel,
} from '../../infrastructure/local/harness/services/opencode-sdk/opencode-model-catalog.js';
import { importBundledPiSdk } from '../../infrastructure/local/harness/services/pi-sdk/pi-sdk-package.js';
import { expandPiModelVariantIds } from '../../infrastructure/local/harness/services/pi-sdk/pure.js';
import type { RemoteAgentService } from '../../infrastructure/local/harness/services/remote-agent-service.js';

vi.mock('../../../api.js', () => ({
  api: {
    machines: { refreshCapabilities: 'mock-refreshCapabilities' },
    harnesses: {},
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
    availableHarnesses: ['opencode-sdk', 'pi-sdk', 'deepseek-sdk'],
    harnessVersions: {},
  }),
}));

const GATEWAY_MODEL_PREFIX = 'chatroom-local-ai-gateway/';

const RAW_DEEPSEEK: OpencodeProviderModel = {
  id: 'deepseek-v4.1-flash',
  modelID: 'deepseek-v4.1-flash',
  providerID: 'opencode-go',
  name: 'DeepSeek V4.1 Flash',
  type: 'chat',
  enabled: true,
  limit: { context: 1000000, output: 384000 },
  variants: [{ id: 'low' }, { id: 'high' }, { id: 'max' }],
};

const RAW_MUSE: OpencodeProviderModel = {
  id: 'muse-ember-1.1',
  modelID: 'muse-ember-1.1',
  providerID: 'opencode-go',
  name: 'Muse Ember 1.1',
  type: 'chat',
  enabled: true,
  limit: { context: 1048576, output: 270000 },
  variants: [
    { id: 'minimal' },
    { id: 'low' },
    { id: 'medium' },
    { id: 'high' },
    { id: 'xhigh' },
    { id: 'max' },
  ],
};

const BUNDLED_DEEPSEEK: PiGatewayModelDefinition = {
  id: 'deepseek-v4.1-flash',
  name: 'DeepSeek V4.1 Flash',
  api: 'openai-completions',
  reasoning: true,
  thinkingLevelMap: {
    off: null,
    minimal: null,
    low: 'low',
    medium: null,
    high: 'high',
    xhigh: null,
    max: 'max',
  },
  cost: { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 },
  contextWindow: 1000000,
  maxTokens: 384000,
  compat: { supportsStore: false, supportsStrictMode: true, maxTokensField: 'max_tokens' },
};

const cleanups: (() => Promise<void>)[] = [];

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
  setActiveAIGatewayRouting(undefined);
  vi.restoreAllMocks();
});

describe('refreshModelsEffect — gateway harness model catalogs', () => {
  it('updates opencode-sdk, pi-sdk, and deepseek-sdk from the live gateway catalog on a manual refresh', async () => {
    const home = await fs.mkdtemp(join(tmpdir(), 'refresh-models-gateway-harnesses-'));
    cleanups.push(async () => {
      await fs.rm(home, { recursive: true, force: true });
    });
    const agentDir = join(home, '.pi', 'agent');
    await fs.mkdir(agentDir, { recursive: true });
    const authPath = join(agentDir, 'auth.json');
    await fs.writeFile(
      authPath,
      JSON.stringify({ 'opencode-go': { type: 'api_key', key: 'test-pi-key' } }),
      { mode: 0o600 }
    );

    const machineId = 'machine-gateway-harnesses';
    let rawCatalog: OpencodeProviderModel[] = [RAW_DEEPSEEK];
    const runtime = createAIGateway({
      machineId,
      homeDir: home,
      upstreamBaseUrl: 'http://127.0.0.1:1',
      port: 0,
      log: () => undefined,
      fetchRawModelCatalog: async () => rawCatalog,
      loadPiGatewayModelDefinitions: async () => [BUNDLED_DEEPSEEK],
    });
    cleanups.push(async () => {
      await runtime.stop();
    });

    await runtime.start();
    await runtime.createConnection({
      label: 'Primary',
      apiKey: 'key-gateway-harnesses-1111',
    });

    const pushed: Record<string, string[]>[] = [];
    const mutation = vi.fn(
      async (_ref: unknown, pushArgs: { availableModels: Record<string, string[]> }) => {
        pushed.push(pushArgs.availableModels);
        return null;
      }
    );

    const opencodeSource = {
      isInstalled: async () => true,
      listModels: async () => expandGatewayProviderCatalog(getActiveAIGatewayOpencodeModels()),
    } as unknown as RemoteAgentService;

    const piSource = {
      isInstalled: async () => true,
      listModels: async () => {
        const gatewayActive = getActiveAIGatewayRouting() !== undefined;
        const activeOptions = getActivePiModelRuntimeOptions();
        const sdk = await importBundledPiSdk();
        const modelRuntime = await sdk.ModelRuntime.create({
          modelsPath: activeOptions?.modelsPath ?? null,
          authPath,
        });
        return (await modelRuntime.getAvailable())
          .filter((entry) => gatewayActive || entry.provider !== 'chatroom-local-ai-gateway')
          .flatMap((entry) => expandPiModelVariantIds(`${entry.provider}/${entry.id}`, entry));
      },
    } as unknown as RemoteAgentService;

    const deepseekSource = {
      isInstalled: async () => true,
      listModels: async () => listDeepseekModelIds(),
    } as unknown as RemoteAgentService;

    const init = createMockDaemonSessionInit({
      client: { query: vi.fn() } as unknown as DaemonSessionInit['client'],
      backend: { mutation, query: vi.fn() } as unknown as DaemonSessionInit['backend'],
      config: {
        machineId,
        hostname: 'test-host',
        os: 'darwin',
        registeredAt: '2026-01-01T00:00:00Z',
        lastSyncedAt: '2026-01-01T00:00:00Z',
        availableHarnesses: ['opencode-sdk', 'pi-sdk', 'deepseek-sdk'],
        harnessVersions: {},
      } as unknown as DaemonSessionInit['config'],
      agentServices: new Map<string, RemoteAgentService>([
        ['opencode-sdk', opencodeSource],
        ['pi-sdk', piSource],
        ['deepseek-sdk', deepseekSource],
      ]),
      lastPushedModels: null,
      lastPushedHarnessFingerprint: null,
    });

    const layers = daemonSessionToLayers(init, {
      gateway: { refreshModelCatalog: () => runtime.refreshModelCatalog() },
    });

    const initial = await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));
    expect(initial.kind).toBe('pushed');
    const initialModels = pushed.at(-1) ?? {};
    for (const harness of ['opencode-sdk', 'pi-sdk', 'deepseek-sdk']) {
      const models = initialModels[harness] ?? [];
      expect(models).toContain(`${GATEWAY_MODEL_PREFIX}deepseek-v4.1-flash`);
      expect(
        models.filter((model) => model.startsWith(`${GATEWAY_MODEL_PREFIX}muse-ember-1.1`))
      ).toEqual([]);
    }

    rawCatalog = [RAW_DEEPSEEK, RAW_MUSE];
    const outcome = await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));
    expect(outcome.kind).toBe('pushed');
    const refreshed = pushed.at(-1) ?? {};

    const opencode = refreshed['opencode-sdk'] ?? [];
    expect(opencode).toContain(`${GATEWAY_MODEL_PREFIX}muse-ember-1.1`);
    expect(opencode).toContain(`${GATEWAY_MODEL_PREFIX}muse-ember-1.1[variant=max]`);

    const pi = refreshed['pi-sdk'] ?? [];
    expect(pi).toContain(`${GATEWAY_MODEL_PREFIX}muse-ember-1.1`);
    expect(pi).toContain(`${GATEWAY_MODEL_PREFIX}muse-ember-1.1[thinking=max]`);

    const deepseek = refreshed['deepseek-sdk'] ?? [];
    expect(deepseek).toContain(`${GATEWAY_MODEL_PREFIX}muse-ember-1.1`);
    expect(deepseek).toContain(`${GATEWAY_MODEL_PREFIX}muse-ember-1.1[thinking=low]`);
    expect(deepseek).toContain(`${GATEWAY_MODEL_PREFIX}muse-ember-1.1[thinking=high]`);
    expect(deepseek).toContain(`${GATEWAY_MODEL_PREFIX}muse-ember-1.1[thinking=max]`);
    expect(deepseek).not.toContain(`${GATEWAY_MODEL_PREFIX}muse-ember-1.1[thinking=medium]`);
    expect(deepseek.some((model) => model.includes('muse-ember-1.1[thinking=medium]'))).toBe(false);

    const patchText = await fs.readFile(aiGatewayDeepseekPatchPath(machineId, home), 'utf8');
    const parsed = parse(patchText, { logLevel: 'silent' }) as {
      insert: { config: { compat: unknown; models: Record<string, unknown>[] } }[];
    }[];
    const route = parsed[0]?.insert[0]?.config;
    expect(route?.compat).toEqual({ thinkingFormat: 'deepseek' });
    expect(route?.models?.find((model) => model.id === 'muse-ember-1.1')).toMatchObject({
      reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
      compat: { thinkingFormat: 'openai' },
    });

    expect(resolveDeepseekRoute(`${GATEWAY_MODEL_PREFIX}muse-ember-1.1[thinking=high]`)).toEqual({
      provider: 'chatroom-local-ai-gateway',
      model: 'muse-ember-1.1',
      reasoningEffort: 'high',
    });
    expect(() =>
      resolveDeepseekRoute(`${GATEWAY_MODEL_PREFIX}muse-ember-1.1[thinking=medium]`)
    ).toThrow();
  });
});
