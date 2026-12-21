import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import {
  DEEPSEEK_GATEWAY_PATCH_ID,
  buildDeepseekGatewayRouteConfig,
  loadDeepseekGatewayModelDefinitions,
  writeDeepseekGatewayPatch,
} from './deepseek-routing.js';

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
});

describe('writeDeepseekGatewayPatch', () => {
  it('writes a provider-row insert with a !!js token expression and owner-only modes', async () => {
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
