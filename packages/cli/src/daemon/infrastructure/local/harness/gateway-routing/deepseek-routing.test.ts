import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import {
  DEEPSEEK_GATEWAY_MODEL_DEFINITIONS,
  DEEPSEEK_GATEWAY_PATCH_ID,
  DEEPSEEK_GATEWAY_SESSION_ENV,
  DEEPSEEK_GATEWAY_SESSION_HEADER,
  buildDeepseekGatewayModelDefinitions,
  buildDeepseekGatewayRouteConfig,
  loadDeepseekGatewayModelDefinitions,
  writeDeepseekGatewayPatch,
  type DeepseekGatewayModelDefinition,
} from './deepseek-routing.js';
import type { LiveGatewayModel } from './live-model-catalog.js';

const LIVE_MUSE: LiveGatewayModel = {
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

const STATIC_DEEPSEEK = {
  id: 'deepseek-v4.1-flash',
  name: 'DeepSeek V4.1 Flash',
  contextWindow: 1000000,
  reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
};

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
});

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'deepseek-routing-test-'));
  cleanups.push(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

describe('buildDeepseekGatewayRouteConfig', () => {
  it('maps definitions to the provider route with a /v1 base URL', () => {
    const config = buildDeepseekGatewayRouteConfig(
      [
        {
          id: 'deepseek-v4.1-flash',
          name: 'DeepSeek V4.1 Flash',
          contextWindow: 1048576,
          maxTokens: 8192,
          reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
        },
      ],
      { baseUrl: 'http://127.0.0.1:4567', token: 'gateway-token' }
    );

    expect(config).toMatchObject({
      provider: 'chatroom-local-ai-gateway',
      displayName: 'Chatroom Local AI Gateway',
      apiKeyEnv: 'CHATROOM_LOCAL_AI_GATEWAY_API_KEY',
      api: 'openai-completions',
      baseURL: 'http://127.0.0.1:4567/v1',
      compat: { thinkingFormat: 'deepseek' },
      models: [
        {
          id: 'deepseek-v4.1-flash',
          name: 'DeepSeek V4.1 Flash',
          contextWindow: 1048576,
          maxTokens: 8192,
          reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
        },
      ],
    });
  });

  it('strips a trailing slash before appending /v1', () => {
    const config = buildDeepseekGatewayRouteConfig([{ id: 'deepseek-v4.1-flash' }], {
      baseUrl: 'http://127.0.0.1:4567/',
      token: 'gateway-token',
    });
    expect(config?.baseURL).toBe('http://127.0.0.1:4567/v1');
  });

  it('returns undefined when there are no models', () => {
    expect(
      buildDeepseekGatewayRouteConfig([], {
        baseUrl: 'http://127.0.0.1:4567',
        token: 'gateway-token',
      })
    ).toBeUndefined();
  });

  it('keeps the route-level deepseek format and adds per-model openai compat only when declared', () => {
    const config = buildDeepseekGatewayRouteConfig(
      [
        {
          id: 'deepseek-v4.1-flash',
          name: 'DeepSeek V4.1 Flash',
          reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
        },
        {
          id: 'muse-ember-1.1',
          name: 'Muse Ember 1.1',
          contextWindow: 1048576,
          maxTokens: 270000,
          reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
          thinkingFormat: 'openai',
        },
      ],
      { baseUrl: 'http://127.0.0.1:4567', token: 'gateway-token' }
    );

    expect(config).toMatchObject({
      compat: { thinkingFormat: 'deepseek' },
      models: [
        { id: 'deepseek-v4.1-flash' },
        { id: 'muse-ember-1.1', compat: { thinkingFormat: 'openai' } },
      ],
    });
    const models = config?.models as Record<string, unknown>[];
    expect(models[0]).not.toHaveProperty('compat');
  });
});

describe('writeDeepseekGatewayPatch', () => {
  it('writes a provider-row insert with !!js token and session expressions and owner-only modes', async () => {
    const dir = await tempDir();
    const targetPath = join(dir, 'nested', 'deepseek-gateway.patch.yml');
    const token = 'secret-gateway-token-value';
    const models = await loadDeepseekGatewayModelDefinitions();

    const wrote = await writeDeepseekGatewayPatch({
      targetPath,
      routing: { baseUrl: 'http://127.0.0.1:4567', token },
      models,
    });

    expect(wrote).toBe(true);
    const text = await fs.readFile(targetPath, 'utf8');
    expect(text).toContain(
      'x-chatroom-gateway-token: !!js process.env.CHATROOM_LOCAL_AI_GATEWAY_TOKEN'
    );
    expect(text).toMatch(
      new RegExp(
        `^\\s*${DEEPSEEK_GATEWAY_SESSION_HEADER}: !!js process\\.env\\.${DEEPSEEK_GATEWAY_SESSION_ENV}$`,
        'm'
      )
    );
    expect(text).toContain("name: '@deepseek-ai/dsh-llm-pi-ai/provider'");
    expect(text).toContain('provider: chatroom-local-ai-gateway');
    expect(text).toContain('baseURL: http://127.0.0.1:4567/v1');
    expect(text).toContain('apiKeyEnv: CHATROOM_LOCAL_AI_GATEWAY_API_KEY');
    expect(text).toContain('thinkingFormat: deepseek');
    expect(text).not.toContain(token);

    const parsed = parse(text, { logLevel: 'silent' }) as {
      insert: { id: string; name: string; config: Record<string, unknown> }[];
    }[];
    const row = parsed[0]?.insert[0];
    expect(row?.id).toBe(DEEPSEEK_GATEWAY_PATCH_ID);
    expect(row?.name).toBe('@deepseek-ai/dsh-llm-pi-ai/provider');
    expect(row?.config.provider).toBe('chatroom-local-ai-gateway');
    expect(row?.config.baseURL).toBe('http://127.0.0.1:4567/v1');
    expect(row?.config.headers).toEqual({
      'x-chatroom-gateway-token': 'process.env.CHATROOM_LOCAL_AI_GATEWAY_TOKEN',
      'x-opencode-session': 'process.env.CHATROOM_LOCAL_AI_GATEWAY_SESSION_ID',
    });
    expect(row?.config.models).toEqual([
      {
        id: 'deepseek-v4.1-flash',
        name: 'DeepSeek V4.1 Flash',
        reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
      },
    ]);

    expect((await fs.stat(targetPath)).mode & 0o777).toBe(0o600);
    expect((await fs.stat(dirname(targetPath))).mode & 0o777).toBe(0o700);
  });

  it('parses a synthesized live model with per-model openai compat beside the route-level deepseek format', async () => {
    const dir = await tempDir();
    const targetPath = join(dir, 'deepseek-gateway.patch.yml');

    await writeDeepseekGatewayPatch({
      targetPath,
      routing: { baseUrl: 'http://127.0.0.1:4567', token: 'gateway-token' },
      models: [
        {
          id: 'muse-ember-1.1',
          name: 'Muse Ember 1.1',
          contextWindow: 1048576,
          maxTokens: 270000,
          reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
          thinkingFormat: 'openai',
        },
      ],
    });

    const parsed = parse(await fs.readFile(targetPath, 'utf8'), { logLevel: 'silent' }) as {
      insert: { config: Record<string, unknown> }[];
    }[];
    const config = parsed[0]?.insert[0]?.config;
    expect(config?.compat).toEqual({ thinkingFormat: 'deepseek' });
    expect(config?.models).toEqual([
      {
        id: 'muse-ember-1.1',
        name: 'Muse Ember 1.1',
        contextWindow: 1048576,
        maxTokens: 270000,
        reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
        compat: { thinkingFormat: 'openai' },
      },
    ]);
  });

  it('removes a stale patch file and returns false when models are empty', async () => {
    const dir = await tempDir();
    const targetPath = join(dir, 'deepseek-gateway.patch.yml');
    await fs.writeFile(targetPath, 'stale');

    const wrote = await writeDeepseekGatewayPatch({
      targetPath,
      routing: { baseUrl: 'http://127.0.0.1:4567', token: 'gateway-token' },
      models: [],
    });

    expect(wrote).toBe(false);
    await expect(fs.access(targetPath)).rejects.toThrow();
  });
});

describe('buildDeepseekGatewayModelDefinitions', () => {
  it('synthesizes a live-only model with matched DeepSeek levels and openai thinkingFormat', () => {
    const result = buildDeepseekGatewayModelDefinitions({
      liveModels: [LIVE_MUSE],
      bundled: [],
    });

    expect(result).toEqual([
      {
        id: 'muse-ember-1.1',
        name: 'Muse Ember 1.1',
        contextWindow: 1048576,
        maxTokens: 270000,
        reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
        thinkingFormat: 'openai',
      },
    ]);
  });

  it('reuses a static definition unchanged on an id match with no added thinkingFormat', () => {
    const bundled = [STATIC_DEEPSEEK];
    const result = buildDeepseekGatewayModelDefinitions({
      liveModels: [
        {
          ...LIVE_MUSE,
          id: 'deepseek-v4.1-flash',
          modelID: 'deepseek-v4.1-flash',
          name: 'Live Name Ignored',
          variants: [{ id: 'low' }],
        },
      ],
      bundled,
    });

    expect(result).toEqual(bundled);
    expect(result[0]).not.toHaveProperty('thinkingFormat');
    expect(result[0]).not.toBe(bundled[0]);
  });

  it('returns static definitions in static order when the live catalog is empty and copies them defensively', () => {
    const bundled: DeepseekGatewayModelDefinition[] = [
      { id: 'z-model', name: 'Z Model' },
      { ...STATIC_DEEPSEEK, reasoningEfforts: { ...STATIC_DEEPSEEK.reasoningEfforts } },
    ];
    const result = buildDeepseekGatewayModelDefinitions({ liveModels: [], bundled });

    expect(result).toEqual(bundled);
    expect(result.map((entry) => entry.id)).toEqual(['z-model', 'deepseek-v4.1-flash']);
    result[0]!.id = 'mutated';
    result[1]!.reasoningEfforts!.high = 'mutated';
    expect(bundled[0]!.id).toBe('z-model');
    expect(bundled[1]!.reasoningEfforts?.high).toBe('high');
  });

  it('uses the static definitions through the static source when the live catalog is empty', () => {
    const result = buildDeepseekGatewayModelDefinitions({
      liveModels: [],
      bundled: DEEPSEEK_GATEWAY_MODEL_DEFINITIONS,
    });
    expect(result).toEqual(DEEPSEEK_GATEWAY_MODEL_DEFINITIONS);
  });

  it('drops live variants the DeepSeek vocabulary cannot express and lists only matched levels', () => {
    const unmappable = buildDeepseekGatewayModelDefinitions({
      liveModels: [
        {
          ...LIVE_MUSE,
          variants: [{ id: 'minimal' }, { id: 'medium' }, { id: 'xhigh' }],
        },
      ],
      bundled: [],
    });
    expect(unmappable).toEqual([
      {
        id: 'muse-ember-1.1',
        name: 'Muse Ember 1.1',
        contextWindow: 1048576,
        maxTokens: 270000,
        thinkingFormat: 'openai',
      },
    ]);
    expect(unmappable[0]).not.toHaveProperty('reasoningEfforts');

    const partial = buildDeepseekGatewayModelDefinitions({
      liveModels: [{ ...LIVE_MUSE, variants: [{ id: 'minimal' }, { id: 'low' }, { id: 'max' }] }],
      bundled: [],
    });
    expect(partial[0]?.reasoningEfforts).toEqual({ off: null, low: 'low', max: 'max' });
  });

  it('omits invalid or non-integer limits and falls back to the base id for an empty name', () => {
    const result = buildDeepseekGatewayModelDefinitions({
      liveModels: [
        {
          id: 'fractional-limit',
          modelID: 'fractional-limit',
          providerID: 'opencode-go',
          name: '   ',
          limit: { context: 1048576.5, output: '270000' },
        },
        {
          id: 'invalid-limits',
          modelID: 'invalid-limits',
          providerID: 'opencode-go',
          name: '',
          limit: { context: -1, output: 0 },
        },
        {
          id: 'non-finite',
          modelID: 'non-finite',
          providerID: 'opencode-go',
          name: '',
          limit: { context: Number.POSITIVE_INFINITY, output: 100.5 },
        },
        {
          id: 'context-only',
          modelID: 'context-only',
          providerID: 'opencode-go',
          name: '',
          limit: { context: 128000 },
        },
      ],
      bundled: [],
    });

    expect(result).toEqual([
      { id: 'fractional-limit', name: 'fractional-limit', thinkingFormat: 'openai' },
      { id: 'invalid-limits', name: 'invalid-limits', thinkingFormat: 'openai' },
      { id: 'non-finite', name: 'non-finite', thinkingFormat: 'openai' },
      {
        id: 'context-only',
        name: 'context-only',
        contextWindow: 128000,
        thinkingFormat: 'openai',
      },
    ]);
  });

  it('filters disabled, non-chat, and non-opencode-go entries and uses modelID over id', () => {
    const mapped = buildDeepseekGatewayModelDefinitions({
      liveModels: [
        { ...LIVE_MUSE, id: 'other-provider', modelID: 'other-provider', providerID: 'openai' },
        { ...LIVE_MUSE, id: 'disabled-model', modelID: 'disabled-model', enabled: false },
        { ...LIVE_MUSE, id: 'embedding-model', modelID: 'embedding-model', type: 'embedding' },
        { ...LIVE_MUSE, id: 'raw-id', modelID: '  muse-ember-1.1  ' },
      ],
      bundled: [],
    });
    expect(mapped.map((entry) => entry.id)).toEqual(['muse-ember-1.1']);

    const allFiltered = buildDeepseekGatewayModelDefinitions({
      liveModels: [
        { ...LIVE_MUSE, id: 'other-provider', modelID: 'other-provider', providerID: 'openai' },
        { ...LIVE_MUSE, id: 'disabled-model', modelID: 'disabled-model', enabled: false },
        { ...LIVE_MUSE, id: 'embedding-model', modelID: 'embedding-model', type: 'embedding' },
        { ...LIVE_MUSE, id: '   ', modelID: '   ' },
      ],
      bundled: [STATIC_DEEPSEEK],
    });
    expect(allFiltered).toEqual([STATIC_DEEPSEEK]);
  });
});

describe('loadDeepseekGatewayModelDefinitions', () => {
  it('returns a defensive copy of the gateway-owned list', async () => {
    const first = await loadDeepseekGatewayModelDefinitions();
    expect(first).toEqual([
      {
        id: 'deepseek-v4.1-flash',
        name: 'DeepSeek V4.1 Flash',
        reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
      },
    ]);

    first[0]!.id = 'mutated';
    first[0]!.reasoningEfforts!.high = 'mutated';
    const second = await loadDeepseekGatewayModelDefinitions();
    expect(second[0]!.id).toBe('deepseek-v4.1-flash');
    expect(second[0]!.reasoningEfforts?.high).toBe('high');
  });

  it('does not depend on OpenCode or Pi routing modules', async () => {
    const source = await fs.readFile(new URL('./deepseek-routing.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/opencode-routing|pi-routing|opencode-model-catalog/);
  });
});
