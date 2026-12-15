import { describe, expect, it } from 'vitest';

import { applyActiveOpencodeGatewayEnv, withOpencodeGatewayEnv } from './opencode-routing.js';
import { setActiveAiGatewayRouting } from '../runtime/active-routing.js';

const ROUTING = { baseUrl: 'http://127.0.0.1:4567', token: 'gateway-token-abc' };

describe('withOpencodeGatewayEnv', () => {
  it('returns env unchanged when routing is undefined', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/bin', OPENCODE_CONFIG_CONTENT: '{"x":1}' };
    expect(withOpencodeGatewayEnv(env, undefined)).toBe(env);
  });

  it('adds the opencode-go provider baseURL and gateway token header without mutating input', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/bin', HOME: '/home/test' };
    const result = withOpencodeGatewayEnv(env, ROUTING);
    expect(result).not.toBe(env);
    expect(result.PATH).toBe('/bin');
    expect(result.HOME).toBe('/home/test');
    expect(env.OPENCODE_CONFIG_CONTENT).toBeUndefined();
    expect(JSON.parse(result.OPENCODE_CONFIG_CONTENT ?? '{}')).toEqual({
      providers: {
        'opencode-go': {
          settings: {
            baseURL: ROUTING.baseUrl,
            headers: { 'x-chatroom-gateway-token': ROUTING.token },
          },
        },
      },
    });
  });

  it('merges existing OPENCODE_CONFIG_CONTENT and preserves other providers and settings', () => {
    const existing = {
      theme: 'dark',
      providers: {
        other: { settings: { baseURL: 'http://other.example' } },
        'opencode-go': {
          apiKey: 'user-key',
          settings: {
            baseURL: 'https://old.example',
            headers: { 'x-keep': 'yes', 'x-chatroom-gateway-token': 'old-token' },
            customSetting: true,
          },
        },
      },
    };
    const env: NodeJS.ProcessEnv = {
      PATH: '/bin',
      OPENCODE_CONFIG_CONTENT: JSON.stringify(existing),
    };
    const result = withOpencodeGatewayEnv(env, ROUTING);
    expect(JSON.parse(result.OPENCODE_CONFIG_CONTENT ?? '{}')).toEqual({
      theme: 'dark',
      providers: {
        other: { settings: { baseURL: 'http://other.example' } },
        'opencode-go': {
          apiKey: 'user-key',
          settings: {
            baseURL: ROUTING.baseUrl,
            headers: { 'x-keep': 'yes', 'x-chatroom-gateway-token': ROUTING.token },
            customSetting: true,
          },
        },
      },
    });
    expect(env.OPENCODE_CONFIG_CONTENT).toBe(JSON.stringify(existing));
  });

  it('leaves env unchanged when existing config content is not a JSON object', () => {
    const invalidEnv: NodeJS.ProcessEnv = { OPENCODE_CONFIG_CONTENT: 'not json' };
    expect(withOpencodeGatewayEnv(invalidEnv, ROUTING)).toBe(invalidEnv);
    const arrayEnv: NodeJS.ProcessEnv = { OPENCODE_CONFIG_CONTENT: '[]' };
    expect(withOpencodeGatewayEnv(arrayEnv, ROUTING)).toBe(arrayEnv);
  });
});

describe('applyActiveOpencodeGatewayEnv', () => {
  it('applies the active routing descriptor and becomes a no-op when cleared', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/bin' };
    setActiveAiGatewayRouting(ROUTING);
    try {
      const routed = applyActiveOpencodeGatewayEnv(env);
      const config = JSON.parse(routed.OPENCODE_CONFIG_CONTENT ?? '{}') as {
        providers: Record<string, { settings: { baseURL: string } }>;
      };
      expect(config.providers['opencode-go']?.settings.baseURL).toBe(ROUTING.baseUrl);
      expect(routed.OPENCODE_CONFIG_CONTENT).toContain(ROUTING.token);
    } finally {
      setActiveAiGatewayRouting(undefined);
    }
    expect(applyActiveOpencodeGatewayEnv(env)).toBe(env);
  });
});
