import { describe, expect, it } from 'vitest';

import { buildBreakoutExecEnv, type BreakoutExecEnvInput } from './breakout-exec-env.js';
import { BREAKOUT_ENV } from '../../../../commands/agent-command-surface/command-binding.js';

const HOSTILE_SDK_ENV = {
  ANTHROPIC_API_KEY: 'leak',
  ANTHROPIC_AUTH_TOKEN: 'leak',
  ANTHROPIC_BASE_URL: 'https://leak.example',
  CLAUDE_CODE_OAUTH_TOKEN: 'leak',
  CLAUDE_CODE_USE_BEDROCK: '1',
  CLAUDE_CODE_USE_VERTEX: '1',
  AWS_ACCESS_KEY_ID: 'leak',
  GOOGLE_APPLICATION_CREDENTIALS: 'leak',
  CLOUD_ML_REGION: 'leak',
  CLAUDE_CODE_MAX_OUTPUT_TOKENS: '32000',
  CLAUDE_AGENT_SDK_TRACE: '1',
  GIT_EDITOR: 'vim',
};

function input(overrides: Partial<BreakoutExecEnvInput> = {}): BreakoutExecEnvInput {
  return {
    sdkEnv: {},
    credential: { kind: 'oauth_token', secret: 'sk-ant-oat-SECRET', updatedAt: 1 },
    breakoutSessionId: 'session-abc',
    chatroomId: 'room1',
    gatewayUrl: 'http://host.docker.internal:41000',
    containerConvexUrl: 'http://host.docker.internal:3210',
    ...overrides,
  };
}

describe('buildBreakoutExecEnv', () => {
  it('forwards an oauth_token as CLAUDE_CODE_OAUTH_TOKEN and never ANTHROPIC_API_KEY', () => {
    const env = buildBreakoutExecEnv(input({ sdkEnv: HOSTILE_SDK_ENV }));

    expect(env.names).toContain('CLAUDE_CODE_OAUTH_TOKEN');
    expect(env.names).not.toContain('ANTHROPIC_API_KEY');
    expect(env.names).not.toContain('ANTHROPIC_AUTH_TOKEN');
    expect(env.names).not.toContain('ANTHROPIC_BASE_URL');
    expect(env.values.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat-SECRET');
  });

  it('forwards an api_key as ANTHROPIC_API_KEY and never CLAUDE_CODE_OAUTH_TOKEN', () => {
    const env = buildBreakoutExecEnv(
      input({
        sdkEnv: HOSTILE_SDK_ENV,
        credential: { kind: 'api_key', secret: 'sk-ant-api-SECRET', updatedAt: 1 },
      })
    );

    expect(env.names).toContain('ANTHROPIC_API_KEY');
    expect(env.names).not.toContain('CLAUDE_CODE_OAUTH_TOKEN');
    expect(env.values.ANTHROPIC_API_KEY).toBe('sk-ant-api-SECRET');
    const credentialNames = ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'].filter((name) =>
      env.names.includes(name)
    );
    expect(credentialNames).toHaveLength(1);
  });

  it('drops provider switches and cloud credentials from a hostile SDK env', () => {
    const env = buildBreakoutExecEnv(
      input({
        sdkEnv: HOSTILE_SDK_ENV,
        credential: { kind: 'api_key', secret: 'sk-ant-api-SECRET', updatedAt: 1 },
      })
    );

    expect(env.values.ANTHROPIC_API_KEY).toBe('sk-ant-api-SECRET');
    expect(env.names.some((name) => name.startsWith('AWS_'))).toBe(false);
    expect(env.names.some((name) => name.startsWith('GOOGLE_'))).toBe(false);
    expect(env.names.some((name) => name.startsWith('CLOUD_ML_'))).toBe(false);
    expect(env.names.some((name) => name.startsWith('CLAUDE_CODE_USE_'))).toBe(false);
    expect(env.values.CLAUDE_CODE_MAX_OUTPUT_TOKENS).toBe('32000');
    expect(env.values.CLAUDE_AGENT_SDK_TRACE).toBe('1');
  });

  it('carries the room-scoped breakout session variables under the shared env names', () => {
    const env = buildBreakoutExecEnv(input());

    expect(env.values[BREAKOUT_ENV.session]).toBe('session-abc');
    expect(env.values[BREAKOUT_ENV.chatroomId]).toBe('room1');
    expect(env.names).toContain(BREAKOUT_ENV.session);
    expect(env.names).toContain(BREAKOUT_ENV.chatroomId);
  });

  it('carries the daemon gateway URL under its shared env name', () => {
    const env = buildBreakoutExecEnv(input());

    expect(BREAKOUT_ENV.gatewayUrl).toBe('CHATROOM_BREAKOUT_GATEWAY_URL');
    expect(env.names).toContain('CHATROOM_BREAKOUT_GATEWAY_URL');
    expect(env.values.CHATROOM_BREAKOUT_GATEWAY_URL).toBe('http://host.docker.internal:41000');
  });

  it('never forwards a CHATROOM_LOCAL_WEB_* key or its value', () => {
    const env = buildBreakoutExecEnv(
      input({
        sdkEnv: {
          CHATROOM_LOCAL_WEB_PORT: '28766',
          CHATROOM_LOCAL_WEB_TOKEN: 'local-web-SECRET',
        },
      })
    );

    expect(env.names.some((name) => name.startsWith('CHATROOM_LOCAL_WEB_'))).toBe(false);
    expect(Object.values(env.values).some((value) => value.includes('local-web-SECRET'))).toBe(
      false
    );
  });

  it('sets CHATROOM_CONVEX_URL only when a container URL is given (never for production)', () => {
    const local = buildBreakoutExecEnv(
      input({ containerConvexUrl: 'http://host.docker.internal:3210' })
    );
    expect(local.values.CHATROOM_CONVEX_URL).toBe('http://host.docker.internal:3210');

    const production = buildBreakoutExecEnv(input({ containerConvexUrl: null }));
    expect(production.names).not.toContain('CHATROOM_CONVEX_URL');
    expect(production.values).not.toHaveProperty('CHATROOM_CONVEX_URL');
  });

  it('forces the git editors to true, overriding any SDK value', () => {
    const env = buildBreakoutExecEnv(input({ sdkEnv: HOSTILE_SDK_ENV }));

    expect(env.values.GIT_EDITOR).toBe('true');
    expect(env.values.GIT_SEQUENCE_EDITOR).toBe('true');
  });

  it('is deterministic for identical input', () => {
    const first = buildBreakoutExecEnv(input({ sdkEnv: HOSTILE_SDK_ENV }));
    const second = buildBreakoutExecEnv(input({ sdkEnv: HOSTILE_SDK_ENV }));

    expect(second.names).toEqual(first.names);
  });
});
