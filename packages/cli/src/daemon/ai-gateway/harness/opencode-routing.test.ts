import { describe, expect, it } from 'vitest';

import {
  buildOpenCodeGatewayProvider,
  applyActiveOpencodeGatewayEnv,
  withOpencodeGatewayEnv,
} from './opencode-routing.js';
import type { OpencodeProviderModel } from '../../infrastructure/local/harness/services/opencode-sdk/opencode-model-catalog.js';
import { setActiveAIGatewayRouting } from '../runtime/active-routing.js';

const ROUTING = { baseUrl: 'http://127.0.0.1:4567', token: 'gateway-token-abc' };

const MODELS: OpencodeProviderModel[] = [
  {
    id: 'deepseek-v4.1-flash',
    modelID: 'deepseek-v4.1-flash',
    providerID: 'opencode-go',
    name: 'DeepSeek V4.1 Flash',
    package: '@opencode/ai/providers/openai-compatible',
    settings: { baseURL: 'https://upstream.example', customSetting: true },
    variants: [
      { id: 'default' },
      {
        id: 'max',
        settings: { reasoningEffort: 'max' },
        headers: { 'x-variant': 'max' },
        body: { reasoning: { effort: 'max' } },
      },
    ],
    capabilities: { reasoning: true },
    compatibility: { supportsUsageInStreaming: true },
    limit: { context: 128000, output: 16384 },
    enabled: true,
  },
];

const EXPECTED_GATEWAY_PROVIDER = {
  name: 'Chatroom Local AI Gateway',
  package: '@opencode/ai/providers/openai-compatible',
  settings: { baseURL: ROUTING.baseUrl },
  headers: { 'x-chatroom-gateway-token': ROUTING.token },
  models: {
    'deepseek-v4.1-flash': {
      name: 'DeepSeek V4.1 Flash',
      package: '@opencode/ai/providers/openai-compatible',
      variants: [
        { id: 'default' },
        {
          id: 'max',
          settings: { reasoningEffort: 'max' },
          headers: { 'x-variant': 'max' },
          body: { reasoning: { effort: 'max' } },
        },
      ],
      capabilities: { reasoning: true },
      compatibility: { supportsUsageInStreaming: true },
      limit: { context: 128000, output: 16384 },
      settings: { customSetting: true },
    },
  },
};

describe('buildOpenCodeGatewayProvider', () => {
  it('returns undefined when no models are supplied', () => {
    expect(buildOpenCodeGatewayProvider([], ROUTING)).toBeUndefined();
  });

  it('copies model definitions, strips baseURL from model settings, and applies the gateway header', () => {
    const provider = buildOpenCodeGatewayProvider(MODELS, ROUTING);
    expect(provider).toEqual(EXPECTED_GATEWAY_PROVIDER);
    expect(provider?.headers).toEqual({ 'x-chatroom-gateway-token': ROUTING.token });
  });
});

describe('withOpencodeGatewayEnv', () => {
  it('returns env unchanged when routing is undefined', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/bin', OPENCODE_CONFIG_CONTENT: '{"x":1}' };
    expect(withOpencodeGatewayEnv(env, undefined, MODELS)).toBe(env);
  });

  it('returns env unchanged when there are no gateway models', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/bin' };
    expect(withOpencodeGatewayEnv(env, ROUTING, [])).toBe(env);
  });

  it('adds the gateway provider without writing under opencode-go or mutating input', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/bin', HOME: '/home/test' };
    const result = withOpencodeGatewayEnv(env, ROUTING, MODELS);
    expect(result).not.toBe(env);
    expect(result.PATH).toBe('/bin');
    expect(result.HOME).toBe('/home/test');
    expect(env.OPENCODE_CONFIG_CONTENT).toBeUndefined();
    const parsed = JSON.parse(result.OPENCODE_CONFIG_CONTENT ?? '{}') as {
      providers: Record<string, unknown>;
    };
    expect(parsed).toEqual({
      providers: {
        'chatroom-local-ai-gateway': EXPECTED_GATEWAY_PROVIDER,
      },
    });
    expect(parsed.providers['opencode-go']).toBeUndefined();
  });

  it('merges existing OPENCODE_CONFIG_CONTENT and preserves opencode-go and other providers', () => {
    const existing = {
      theme: 'dark',
      providers: {
        other: { settings: { baseURL: 'http://other.example' } },
        'opencode-go': {
          apiKey: 'user-key',
          settings: {
            baseURL: 'https://old.example',
            headers: { 'x-keep': 'yes' },
            customSetting: true,
          },
        },
      },
    };
    const envWithExisting: NodeJS.ProcessEnv = {
      PATH: '/bin',
      OPENCODE_CONFIG_CONTENT: JSON.stringify(existing),
    };
    const result = withOpencodeGatewayEnv(envWithExisting, ROUTING, MODELS);
    expect(JSON.parse(result.OPENCODE_CONFIG_CONTENT ?? '{}')).toEqual({
      theme: 'dark',
      providers: {
        other: { settings: { baseURL: 'http://other.example' } },
        'opencode-go': existing.providers['opencode-go'],
        'chatroom-local-ai-gateway': EXPECTED_GATEWAY_PROVIDER,
      },
    });
    expect(envWithExisting.OPENCODE_CONFIG_CONTENT).toBe(JSON.stringify(existing));
    const parsed = JSON.parse(result.OPENCODE_CONFIG_CONTENT ?? '{}') as {
      providers: Record<string, unknown>;
    };
    expect(parsed.providers['opencode-go']).toEqual(existing.providers['opencode-go']);
    expect(JSON.stringify(parsed.providers['opencode-go'])).not.toContain(ROUTING.token);
  });

  it('replaces unparseable or non-object OPENCODE_CONFIG_CONTENT with a gateway config', () => {
    for (const payload of ['not json', '[]', '42', 'null']) {
      const env: NodeJS.ProcessEnv = { OPENCODE_CONFIG_CONTENT: payload };
      const result = withOpencodeGatewayEnv(env, ROUTING, MODELS);
      expect(result).not.toBe(env);
      expect(JSON.parse(result.OPENCODE_CONFIG_CONTENT ?? '{}')).toEqual({
        providers: {
          'chatroom-local-ai-gateway': EXPECTED_GATEWAY_PROVIDER,
        },
      });
      expect(env.OPENCODE_CONFIG_CONTENT).toBe(payload);
    }
  });
});

describe('applyActiveOpencodeGatewayEnv', () => {
  it('applies the active routing descriptor and becomes a no-op when cleared', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/bin' };
    setActiveAIGatewayRouting(ROUTING, undefined, MODELS);
    try {
      const routed = applyActiveOpencodeGatewayEnv(env);
      const config = JSON.parse(routed.OPENCODE_CONFIG_CONTENT ?? '{}') as {
        providers: Record<string, unknown>;
      };
      expect(config.providers['chatroom-local-ai-gateway']).toEqual(EXPECTED_GATEWAY_PROVIDER);
      expect(config.providers['opencode-go']).toBeUndefined();
      expect(routed.OPENCODE_CONFIG_CONTENT).toContain(ROUTING.token);
    } finally {
      setActiveAIGatewayRouting(undefined);
    }
    expect(applyActiveOpencodeGatewayEnv(env)).toBe(env);
  });
});
