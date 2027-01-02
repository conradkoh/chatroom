import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { setActiveAIGatewayRouting } from './active-routing.js';
import {
  buildPiGatewayModelDefinitions,
  buildPiGatewayProvider,
  getActivePiModelRuntimeOptions,
  loadPiGatewayModelDefinitions,
  writePiGatewayModels,
  type PiGatewayModelDefinition,
} from './pi-routing.js';
import type { OpencodeProviderModel } from '../services/opencode-sdk/opencode-model-catalog.js';
import { importBundledPiSdk } from '../services/pi-sdk/pi-sdk-package.js';

const ROUTING = { baseUrl: 'http://127.0.0.1:4567', token: 'gateway-token-pi' };

const GATEWAY_MODELS: PiGatewayModelDefinition[] = [
  {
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
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 16384,
  },
];

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  setActiveAIGatewayRouting(undefined);
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
});

async function tempHome(): Promise<string> {
  const home = await fs.mkdtemp(join(tmpdir(), 'ai-gateway-pi-test-'));
  cleanups.push(async () => {
    await fs.rm(home, { recursive: true, force: true });
  });
  return home;
}

describe('buildPiGatewayProvider', () => {
  it('returns undefined when no models are supplied', () => {
    expect(buildPiGatewayProvider([], ROUTING)).toBeUndefined();
  });

  it('sets the gateway base URL, dummy key, token header, compat, and copied definitions', () => {
    const provider = buildPiGatewayProvider(GATEWAY_MODELS, ROUTING);
    expect(provider).toEqual({
      name: 'Chatroom Local AI Gateway',
      baseUrl: ROUTING.baseUrl,
      apiKey: 'chatroom-local-ai-gateway',
      headers: { 'x-chatroom-gateway-token': ROUTING.token },
      compat: {
        sendSessionAffinityHeaders: true,
        sessionAffinityFormat: 'openai',
        promptCacheKeyMode: 'enabled',
      },
      models: GATEWAY_MODELS,
    });
  });
});

describe('writePiGatewayModels', () => {
  it('copies user models without modifying them, preserves opencode-go, and declares the gateway provider', async () => {
    const home = await tempHome();
    const userModelsPath = join(home, '.pi', 'agent', 'models.json');
    await fs.mkdir(join(home, '.pi', 'agent'), { recursive: true });
    const userOpencodeGo = {
      baseUrl: 'https://old.example',
      headers: { 'x-user-header': 'keep-me' },
      customField: true,
    };
    const userContent = `${JSON.stringify(
      {
        $schema: 'https://example.test/models.schema.json',
        providers: {
          lmstudio: { baseUrl: 'http://localhost:1234/v1' },
          'opencode-go': userOpencodeGo,
        },
      },
      null,
      2
    )}\n`;
    await fs.writeFile(userModelsPath, userContent);

    const targetPath = join(
      home,
      '.chatroom',
      'daemon',
      'machine-pi',
      'ai-gateway',
      'pi-models.json'
    );
    await writePiGatewayModels({
      userModelsPath,
      targetPath,
      routing: ROUTING,
      gatewayModels: GATEWAY_MODELS,
    });

    expect(await fs.readFile(userModelsPath, 'utf8')).toBe(userContent);
    expect((await fs.stat(targetPath)).mode & 0o777).toBe(0o600);
    expect(
      (await fs.stat(join(home, '.chatroom', 'daemon', 'machine-pi', 'ai-gateway'))).mode & 0o777
    ).toBe(0o700);

    const written = JSON.parse(await fs.readFile(targetPath, 'utf8')) as {
      $schema: string;
      providers: Record<string, unknown>;
    };
    expect(written.$schema).toBe('https://example.test/models.schema.json');
    expect(written.providers.lmstudio).toEqual({ baseUrl: 'http://localhost:1234/v1' });
    expect(written.providers['opencode-go']).toEqual(userOpencodeGo);
    expect(written.providers['chatroom-local-ai-gateway']).toEqual({
      name: 'Chatroom Local AI Gateway',
      baseUrl: ROUTING.baseUrl,
      apiKey: 'chatroom-local-ai-gateway',
      headers: { 'x-chatroom-gateway-token': ROUTING.token },
      compat: {
        sendSessionAffinityHeaders: true,
        sessionAffinityFormat: 'openai',
        promptCacheKeyMode: 'enabled',
      },
      models: GATEWAY_MODELS,
    });
  });

  it('creates a gateway-only models file when the user file is absent', async () => {
    const home = await tempHome();
    const targetPath = join(home, 'gateway', 'pi-models.json');
    await writePiGatewayModels({
      userModelsPath: join(home, '.pi', 'agent', 'models.json'),
      targetPath,
      routing: ROUTING,
      gatewayModels: GATEWAY_MODELS,
    });
    const written = JSON.parse(await fs.readFile(targetPath, 'utf8')) as {
      providers: Record<string, unknown>;
    };
    expect(written.providers).toEqual({
      'chatroom-local-ai-gateway': {
        name: 'Chatroom Local AI Gateway',
        baseUrl: ROUTING.baseUrl,
        apiKey: 'chatroom-local-ai-gateway',
        headers: { 'x-chatroom-gateway-token': ROUTING.token },
        compat: {
          sendSessionAffinityHeaders: true,
          sessionAffinityFormat: 'openai',
          promptCacheKeyMode: 'enabled',
        },
        models: GATEWAY_MODELS,
      },
    });
    expect(written.providers['chatroom-local-ai-gateway']).toMatchObject({
      headers: { 'x-chatroom-gateway-token': ROUTING.token },
    });
  });

  it('rejects empty gateway definitions and leaves user config and target untouched', async () => {
    const home = await tempHome();
    const userModelsPath = join(home, 'models.json');
    const userContent = JSON.stringify({
      providers: { 'chatroom-local-ai-gateway': { custom: true } },
    });
    await fs.writeFile(userModelsPath, userContent);
    const targetPath = join(home, 'gateway', 'pi-models.json');

    await expect(
      writePiGatewayModels({
        userModelsPath,
        targetPath,
        routing: ROUTING,
        gatewayModels: [],
      })
    ).rejects.toThrow('AI Gateway Pi model definitions are unavailable');
    await expect(fs.access(targetPath)).rejects.toThrow();
    expect(await fs.readFile(userModelsPath, 'utf8')).toBe(userContent);
  });

  it('rejects a malformed user models file without leaking its content', async () => {
    const home = await tempHome();
    const userModelsPath = join(home, 'models.json');
    await fs.writeFile(userModelsPath, '{ "providers": { "secret": "sk-should-not-leak"');
    const targetPath = join(home, 'gateway', 'pi-models.json');
    let error: Error | undefined;
    try {
      await writePiGatewayModels({
        userModelsPath,
        targetPath,
        routing: ROUTING,
        gatewayModels: GATEWAY_MODELS,
      });
    } catch (err) {
      error = err instanceof Error ? err : new Error(String(err));
    }
    expect(error?.message).toBe('Pi models.json could not be parsed');
    expect(error?.message).not.toContain('sk-should-not-leak');
  });
});

describe('getActivePiModelRuntimeOptions', () => {
  it('returns modelsPath only while routing and models path are active', () => {
    expect(getActivePiModelRuntimeOptions()).toBeUndefined();
    setActiveAIGatewayRouting(ROUTING, '/tmp/pi-models.json');
    expect(getActivePiModelRuntimeOptions()).toEqual({ modelsPath: '/tmp/pi-models.json' });
    setActiveAIGatewayRouting(ROUTING);
    expect(getActivePiModelRuntimeOptions()).toBeUndefined();
    setActiveAIGatewayRouting(undefined, '/tmp/pi-models.json');
    expect(getActivePiModelRuntimeOptions()).toBeUndefined();
  });
});

describe('loadPiGatewayModelDefinitions', () => {
  it('loads stripped opencode-go definitions from the bundled SDK', async () => {
    const definitions = await loadPiGatewayModelDefinitions();
    expect(definitions.length).toBeGreaterThan(0);
    expect(definitions.some((entry) => entry.id === 'deepseek-v4.1-flash')).toBe(true);
    for (const definition of definitions) {
      expect(definition).not.toHaveProperty('provider');
      expect(definition).not.toHaveProperty('baseUrl');
      expect(definition).not.toHaveProperty('type');
    }
  });
});

const LIVE_MUSE: OpencodeProviderModel = {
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
  compat: {
    supportsStore: false,
    supportsStrictMode: true,
    maxTokensField: 'max_tokens',
    thinkingFormat: 'deepseek',
  },
  input: ['text', 'image'],
};

const BUNDLED_OTHER: PiGatewayModelDefinition = {
  id: 'bundled-only',
  name: 'Bundled Only',
  api: 'openai-completions',
};

describe('buildPiGatewayModelDefinitions', () => {
  it('synthesizes a live-only model with the exact mapped field set', () => {
    const result = buildPiGatewayModelDefinitions({
      liveModels: [LIVE_MUSE],
      bundled: [BUNDLED_DEEPSEEK],
    });

    expect(result).toEqual([
      {
        id: 'muse-ember-1.1',
        name: 'Muse Ember 1.1',
        api: 'openai-completions',
        reasoning: true,
        thinkingLevelMap: {
          off: null,
          minimal: 'minimal',
          low: 'low',
          medium: 'medium',
          high: 'high',
          xhigh: 'xhigh',
          max: 'max',
        },
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 1048576,
        maxTokens: 270000,
        compat: { supportsStore: false, supportsStrictMode: true, maxTokensField: 'max_tokens' },
      },
    ]);
  });

  it('reuses the bundled definition unchanged on an id match', () => {
    const bundle = [BUNDLED_DEEPSEEK];
    const result = buildPiGatewayModelDefinitions({
      liveModels: [
        {
          id: 'deepseek-v4.1-flash',
          modelID: 'deepseek-v4.1-flash',
          providerID: 'opencode-go',
          name: 'Live Name Ignored',
          limit: { context: 1, output: 1 },
        },
      ],
      bundled: bundle,
    });

    expect(result).toEqual(bundle);
    expect(result[0]).toEqual(BUNDLED_DEEPSEEK);
  });

  it('drops bundled-only ids while the live catalog has usable models', () => {
    const result = buildPiGatewayModelDefinitions({
      liveModels: [LIVE_MUSE],
      bundled: [BUNDLED_DEEPSEEK, BUNDLED_OTHER],
    });

    expect(result.map((entry) => entry.id)).toEqual(['muse-ember-1.1']);
  });

  it('returns bundled definitions in bundled order when the live catalog is empty', () => {
    const bundled = [BUNDLED_OTHER, BUNDLED_DEEPSEEK];
    const result = buildPiGatewayModelDefinitions({ liveModels: [], bundled });

    expect(result).toEqual(bundled);
  });

  it('keeps one definition per live base model in live order', () => {
    const result = buildPiGatewayModelDefinitions({
      liveModels: [
        { ...LIVE_MUSE, id: 'first-model', modelID: 'first-model', name: 'First' },
        {
          ...LIVE_MUSE,
          id: 'second-raw',
          modelID: 'second-model',
          name: 'Second',
          variants: [{ id: 'low' }],
        },
        {
          ...LIVE_MUSE,
          id: 'second-raw-2',
          modelID: 'second-model',
          name: '',
          variants: [{ id: 'high' }],
        },
      ],
      bundled: [],
    });

    expect(result.map((entry) => entry.id)).toEqual(['first-model', 'second-model']);
    expect(result[1]?.name).toBe('Second');
    expect(result[1]?.thinkingLevelMap).toMatchObject({ low: 'low', high: 'high' });
  });

  it('falls back to the base id when no live name is usable and omits invalid limits', () => {
    const result = buildPiGatewayModelDefinitions({
      liveModels: [
        {
          id: 'muse-ember-1.1',
          modelID: 'muse-ember-1.1',
          providerID: 'opencode-go',
          name: '   ',
          limit: { context: 0, output: -5 },
        },
        {
          id: 'muse-ember-1.2',
          modelID: 'muse-ember-1.2',
          providerID: 'opencode-go',
          name: 'Named Later',
          limit: { context: '1024', output: null },
        },
        {
          id: 'muse-ember-1.3',
          modelID: 'muse-ember-1.3',
          providerID: 'opencode-go',
          name: '',
          limit: { context: 128000 },
        },
      ],
      bundled: [],
    });

    expect(result[0]).toEqual({
      id: 'muse-ember-1.1',
      name: 'muse-ember-1.1',
      api: 'openai-completions',
      reasoning: false,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      compat: { supportsStore: false, supportsStrictMode: true, maxTokensField: 'max_tokens' },
    });
    expect(result[1]).toEqual({
      id: 'muse-ember-1.2',
      name: 'Named Later',
      api: 'openai-completions',
      reasoning: false,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      compat: { supportsStore: false, supportsStrictMode: true, maxTokensField: 'max_tokens' },
    });
    expect(result[2]?.name).toBe('muse-ember-1.3');
    expect(result[2]?.contextWindow).toBe(128000);
    expect(result[2]).not.toHaveProperty('maxTokens');
  });

  it('maps only PI thinking levels and ignores default and none variants', () => {
    const withPlainVariants = buildPiGatewayModelDefinitions({
      liveModels: [
        {
          ...LIVE_MUSE,
          variants: [{ id: 'default' }, { id: 'none' }, { id: 'low' }],
        },
      ],
      bundled: [],
    });
    expect(withPlainVariants[0]?.reasoning).toBe(true);
    expect(withPlainVariants[0]?.thinkingLevelMap).toEqual({
      off: null,
      minimal: null,
      low: 'low',
      medium: null,
      high: null,
      xhigh: null,
      max: null,
    });

    const withoutThinking = buildPiGatewayModelDefinitions({
      liveModels: [{ ...LIVE_MUSE, variants: [{ id: 'default' }, { id: 'none' }] }],
      bundled: [],
    });
    expect(withoutThinking[0]?.reasoning).toBe(false);
    expect(withoutThinking[0]).not.toHaveProperty('thinkingLevelMap');

    const emptyVariants = buildPiGatewayModelDefinitions({
      liveModels: [{ ...LIVE_MUSE, variants: [] }],
      bundled: [],
    });
    expect(emptyVariants[0]?.reasoning).toBe(false);
    expect(emptyVariants[0]).not.toHaveProperty('thinkingLevelMap');
  });

  it('filters non-chat, disabled, non-opencode-go, and empty-id live entries', () => {
    const result = buildPiGatewayModelDefinitions({
      liveModels: [
        { ...LIVE_MUSE, id: 'other-provider', modelID: 'other-provider', providerID: 'openai' },
        { ...LIVE_MUSE, id: 'disabled-model', modelID: 'disabled-model', enabled: false },
        { ...LIVE_MUSE, id: 'embedding-model', modelID: 'embedding-model', type: 'embedding' },
        { ...LIVE_MUSE, id: '   ', modelID: '   ', name: 'Blank Id' },
      ],
      bundled: [BUNDLED_DEEPSEEK, BUNDLED_OTHER],
    });

    expect(result).toEqual([BUNDLED_DEEPSEEK, BUNDLED_OTHER]);
  });

  it('uses modelID as the base id when it differs from id and accepts a missing type', () => {
    const result = buildPiGatewayModelDefinitions({
      liveModels: [
        {
          id: 'raw-id',
          modelID: '  muse-ember-1.1  ',
          providerID: 'opencode-go',
          name: 'Muse Ember 1.1',
        },
      ],
      bundled: [],
    });

    expect(result.map((entry) => entry.id)).toEqual(['muse-ember-1.1']);
  });
});

describe('real Pi ModelRuntime with gateway models file', () => {
  it('lists both providers from the generated file without mutating user files', async () => {
    const home = await tempHome();
    const agentDir = join(home, '.pi', 'agent');
    await fs.mkdir(agentDir, { recursive: true });
    const authPath = join(agentDir, 'auth.json');
    await fs.writeFile(
      authPath,
      JSON.stringify({ 'opencode-go': { type: 'api_key', key: 'test-pi-key' } }),
      { mode: 0o600 }
    );
    const userModelsPath = join(agentDir, 'models.json');
    const userModelsContent = JSON.stringify({
      providers: { lmstudio: { baseUrl: 'http://localhost:1234/v1' } },
    });
    await fs.writeFile(userModelsPath, userModelsContent);
    const targetPath = join(
      home,
      '.chatroom',
      'daemon',
      'machine-pi',
      'ai-gateway',
      'pi-models.json'
    );
    const definitions = await loadPiGatewayModelDefinitions();
    await writePiGatewayModels({
      userModelsPath,
      targetPath,
      routing: ROUTING,
      gatewayModels: definitions,
    });

    const sdk = await importBundledPiSdk();
    const runtime = await sdk.ModelRuntime.create({ modelsPath: targetPath, authPath });

    const direct = runtime.getModel('opencode-go', 'deepseek-v4.1-flash');
    expect(direct).toBeDefined();
    expect(direct?.baseUrl).not.toBe(ROUTING.baseUrl);
    expect(runtime.getProvider('opencode-go')?.baseUrl).not.toBe(ROUTING.baseUrl);
    expect(runtime.getModels('opencode-go').length).toBeGreaterThan(0);

    const gateway = runtime.getModel('chatroom-local-ai-gateway', 'deepseek-v4.1-flash');
    expect(gateway).toBeDefined();
    expect(gateway?.baseUrl).toBe(ROUTING.baseUrl);
    expect(gateway?.provider).toBe('chatroom-local-ai-gateway');
    expect(runtime.getModels('chatroom-local-ai-gateway').length).toBe(definitions.length);
    expect(runtime.getProvider('chatroom-local-ai-gateway')?.baseUrl).toBe(ROUTING.baseUrl);
    if (!gateway) throw new Error('gateway model missing');
    const written = JSON.parse(await fs.readFile(targetPath, 'utf8')) as {
      providers: Record<string, { headers?: Record<string, string> }>;
    };
    expect(written.providers['chatroom-local-ai-gateway']?.headers).toEqual({
      'x-chatroom-gateway-token': ROUTING.token,
    });
    const auth = await runtime.getAuth(gateway);
    expect(auth?.auth.headers).toMatchObject({
      'x-chatroom-gateway-token': ROUTING.token,
    });
    expect(written.providers['opencode-go']).toBeUndefined();

    const available = await runtime.getAvailable();
    expect(
      available.some(
        (entry) => entry.provider === 'opencode-go' && entry.id === 'deepseek-v4.1-flash'
      )
    ).toBe(true);
    expect(
      available.some(
        (entry) =>
          entry.provider === 'chatroom-local-ai-gateway' && entry.id === 'deepseek-v4.1-flash'
      )
    ).toBe(true);

    // The user's models.json stays untouched and no extra files were written to the user agent dir.
    expect(await fs.readFile(userModelsPath, 'utf8')).toBe(userModelsContent);
    const agentEntries = await fs.readdir(agentDir);
    expect(agentEntries.sort()).toEqual(['auth.json', 'models.json']);
  });
});
