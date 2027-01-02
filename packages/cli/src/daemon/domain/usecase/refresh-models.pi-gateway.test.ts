/**
 * End-to-end proof that a manual model refresh rewrites the Pi gateway models
 * file from the live gateway catalog before harness discovery, so the pushed
 * `availableModels['pi-sdk']` includes a newly live gateway model.
 *
 * Uses the real `createAIGateway` runtime, the real `writePiGatewayModels`, and
 * the real Pi SDK `ModelRuntime`. Only the Convex client, machine registration,
 * and backend mutation are substituted.
 */

import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Effect } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { refreshModelsEffect } from './refresh-models.js';
import type * as MachineModule from '../../../infrastructure/machine/index.js';
import { createAIGateway } from '../../ai-gateway/runtime/ai-gateway-runtime.js';
import { daemonSessionToLayers } from '../../entry/daemon-layers.js';
import type { DaemonSessionInit } from '../../entry/daemon-types.js';
import { createMockDaemonSessionInit } from '../../entry/testing/index.js';
import {
  getActiveAIGatewayRouting,
  setActiveAIGatewayRouting,
} from '../../infrastructure/local/harness/gateway-routing/active-routing.js';
import {
  getActivePiModelRuntimeOptions,
  type PiGatewayModelDefinition,
} from '../../infrastructure/local/harness/gateway-routing/pi-routing.js';
import type { OpencodeProviderModel } from '../../infrastructure/local/harness/services/opencode-sdk/opencode-model-catalog.js';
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
    availableHarnesses: ['pi-sdk'],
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

describe('refreshModelsEffect — Pi gateway catalog refresh', () => {
  it('pushes a newly live gateway model for pi-sdk after a manual refresh', async () => {
    const home = await fs.mkdtemp(join(tmpdir(), 'refresh-models-pi-gateway-'));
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

    let rawCatalog: OpencodeProviderModel[] = [RAW_DEEPSEEK];
    const runtime = createAIGateway({
      machineId: 'machine-pi-refresh-e2e',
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
    await runtime.createConnection({ label: 'Primary', apiKey: 'key-pi-refresh-e2e-1111' });

    const pushed: Record<string, string[]>[] = [];
    const mutation = vi.fn(
      async (_ref: unknown, pushArgs: { availableModels: Record<string, string[]> }) => {
        pushed.push(pushArgs.availableModels);
        return null;
      }
    );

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

    const init = createMockDaemonSessionInit({
      client: { query: vi.fn() } as unknown as DaemonSessionInit['client'],
      backend: { mutation, query: vi.fn() } as unknown as DaemonSessionInit['backend'],
      config: {
        machineId: 'test-machine-id',
        hostname: 'test-host',
        os: 'darwin',
        registeredAt: '2026-01-01T00:00:00Z',
        lastSyncedAt: '2026-01-01T00:00:00Z',
        availableHarnesses: ['pi-sdk'],
        harnessVersions: {},
      } as unknown as DaemonSessionInit['config'],
      agentServices: new Map<string, RemoteAgentService>([['pi-sdk', piSource]]),
      lastPushedModels: null,
      lastPushedHarnessFingerprint: null,
    });

    const layers = daemonSessionToLayers(init, {
      gateway: { refreshModelCatalog: () => runtime.refreshModelCatalog() },
    });

    const initial = await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));
    expect(initial.kind).toBe('pushed');
    const initialPiModels = pushed.at(-1)?.['pi-sdk'] ?? [];
    expect(initialPiModels).toContain(`${GATEWAY_MODEL_PREFIX}deepseek-v4.1-flash`);
    expect(initialPiModels).not.toContain(`${GATEWAY_MODEL_PREFIX}muse-ember-1.1`);

    rawCatalog = [RAW_DEEPSEEK, RAW_MUSE];
    const outcome = await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layers)));

    expect(outcome.kind).toBe('pushed');
    const piModels = pushed.at(-1)?.['pi-sdk'] ?? [];
    expect(piModels).toContain(`${GATEWAY_MODEL_PREFIX}muse-ember-1.1`);

    const written = JSON.parse(await fs.readFile(runtime.getPiModelsPath(), 'utf8')) as {
      providers: Record<string, { models?: PiGatewayModelDefinition[] }>;
    };
    const gatewayModels = written.providers['chatroom-local-ai-gateway']?.models ?? [];
    expect(gatewayModels.map((model) => model.id)).toEqual([
      'deepseek-v4.1-flash',
      'muse-ember-1.1',
    ]);
    expect(gatewayModels[0]).toEqual(BUNDLED_DEEPSEEK);
    expect(gatewayModels[1]).toMatchObject({
      id: 'muse-ember-1.1',
      name: 'Muse Ember 1.1',
      api: 'openai-completions',
      contextWindow: 1048576,
      maxTokens: 270000,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    });
  });
});
