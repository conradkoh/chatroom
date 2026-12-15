import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  buildPiGatewayProvider,
  getActivePiModelRuntimeOptions,
  loadPiGatewayModelDefinitions,
  writePiGatewayModels,
  type PiGatewayModelDefinition,
} from './pi-routing.js';
import { importBundledPiSdk } from '../../infrastructure/local/harness/services/pi-sdk/pi-sdk-package.js';
import { setActiveAIGatewayRouting } from '../runtime/active-routing.js';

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
