import { describe, expect, it } from 'vitest';

import { BreakoutRuntimeError } from './breakout-errors.js';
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

const CLAUDE_CREDENTIAL = {
  kind: 'oauth_token' as const,
  secret: 'sk-ant-oat-SECRET',
  updatedAt: 1,
};
const OPENCODE_CREDENTIAL = {
  kind: 'api_key' as const,
  secret: 'sk-opencode-SECRET',
  updatedAt: 2,
};
const PROVIDER_VARIABLES = [
  'OPENCODE_API_KEY',
  'OPENCODE_GO_API_KEY',
  'PI_API_KEY',
  'ANTHROPIC_API_KEY',
  'CLAUDE_CODE_OAUTH_TOKEN',
];

function input(overrides: Partial<BreakoutExecEnvInput> = {}): BreakoutExecEnvInput {
  return {
    sdkEnv: {},
    harness: 'claude-sdk',
    credentials: { anthropic: CLAUDE_CREDENTIAL },
    breakoutSessionId: 'session-abc',
    chatroomId: 'room1',
    gatewayUrl: 'http://host.docker.internal:41000',
    containerConvexUrl: 'http://host.docker.internal:3210',
    ...overrides,
  };
}

/** The error the function throws, or undefined when it returns normally. */
function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

function providerVariablesIn(names: string[]): string[] {
  return PROVIDER_VARIABLES.filter((name) => names.includes(name));
}

/** A daemon env carrying Claude's session plumbing plus every provider credential we must drop. */
const DAEMON_ENV = {
  CLAUDE_CODE_MESSAGING_TOKEN: 'leak',
  CLAUDE_CODE_SESSION_ID: 'leak',
  CLAUDE_AGENT_SDK_SOMETHING: 'leak',
  ANTHROPIC_API_KEY: 'leak',
  OPENCODE_API_KEY: 'leak',
  PI_SOMETHING: 'leak',
};

/** The names a daemon started under Claude Code would carry; a non-Claude room must have none. */
function claudeNames(names: string[]): string[] {
  return names.filter((name) => /^(CLAUDE_CODE_|CLAUDE_AGENT_SDK_)/.test(name));
}

describe('buildBreakoutExecEnv Claude env scope', () => {
  const ANTHROPIC_API_KEY_CREDENTIAL = {
    kind: 'api_key' as const,
    secret: 'sk-ant-api-SECRET',
    updatedAt: 1,
  };

  it('forwards the daemon’s Claude env names to a claude-sdk room', () => {
    const env = buildBreakoutExecEnv(
      input({
        harness: 'claude-sdk',
        credentials: { anthropic: ANTHROPIC_API_KEY_CREDENTIAL },
        sdkEnv: DAEMON_ENV,
      })
    );

    expect(claudeNames(env.names)).toEqual([
      'CLAUDE_AGENT_SDK_SOMETHING',
      'CLAUDE_CODE_MESSAGING_TOKEN',
      'CLAUDE_CODE_SESSION_ID',
    ]);
    expect(env.values.CLAUDE_CODE_SESSION_ID).toBe('leak');
    expect(providerVariablesIn(env.names)).toEqual(['ANTHROPIC_API_KEY']);
    expect(env.values.ANTHROPIC_API_KEY).toBe('sk-ant-api-SECRET');
  });

  it.each(['pi-sdk', 'opencode-sdk'] as const)(
    'forwards no Claude env name to a %s room',
    (harness) => {
      const env = buildBreakoutExecEnv(
        input({
          harness,
          credentials: { opencode: OPENCODE_CREDENTIAL },
          sdkEnv: DAEMON_ENV,
        })
      );

      expect(claudeNames(env.names)).toEqual([]);
      expect(providerVariablesIn(env.names)).toEqual(['OPENCODE_API_KEY']);
      expect(env.values.OPENCODE_API_KEY).toBe('sk-opencode-SECRET');
      expect(Object.values(env.values)).not.toContain('leak');
    }
  );
});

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
        credentials: { anthropic: { kind: 'api_key', secret: 'sk-ant-api-SECRET', updatedAt: 1 } },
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
        credentials: { anthropic: { kind: 'api_key', secret: 'sk-ant-api-SECRET', updatedAt: 1 } },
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

  it('gives opencode-sdk only OPENCODE_API_KEY and none of the Claude credentials', () => {
    const env = buildBreakoutExecEnv(
      input({
        harness: 'opencode-sdk',
        credentials: { opencode: OPENCODE_CREDENTIAL },
      })
    );

    expect(env.names).toContain('OPENCODE_API_KEY');
    expect(env.names).not.toContain('ANTHROPIC_API_KEY');
    expect(env.names).not.toContain('CLAUDE_CODE_OAUTH_TOKEN');
    expect(env.values.OPENCODE_API_KEY).toBe('sk-opencode-SECRET');
  });

  it('gives pi-sdk only OPENCODE_API_KEY and none of the Claude credentials', () => {
    const env = buildBreakoutExecEnv(
      input({
        harness: 'pi-sdk',
        credentials: { opencode: OPENCODE_CREDENTIAL },
      })
    );

    expect(env.names).toContain('OPENCODE_API_KEY');
    expect(env.names).not.toContain('ANTHROPIC_API_KEY');
    expect(env.names).not.toContain('CLAUDE_CODE_OAUTH_TOKEN');
    expect(env.values.OPENCODE_API_KEY).toBe('sk-opencode-SECRET');
  });

  it('refuses claude-sdk when only the opencode credential is stored', () => {
    const thrown = thrownBy(() =>
      buildBreakoutExecEnv(
        input({ harness: 'claude-sdk', credentials: { opencode: OPENCODE_CREDENTIAL } })
      )
    );

    expect(thrown).toBeInstanceOf(BreakoutRuntimeError);
    expect(thrown).toMatchObject({ code: 'BREAKOUT_HARNESS_CREDENTIAL_MISSING' });
    expect((thrown as Error).message).toMatch(/chatroom machine breakout-credential set/);
  });

  it('refuses opencode-sdk and pi-sdk when no opencode credential is stored', () => {
    for (const harness of ['opencode-sdk', 'pi-sdk'] as const) {
      const thrown = thrownBy(() =>
        buildBreakoutExecEnv(input({ harness, credentials: { anthropic: CLAUDE_CREDENTIAL } }))
      );
      expect(thrown).toMatchObject({ code: 'BREAKOUT_HARNESS_CREDENTIAL_MISSING' });
      expect((thrown as Error).message).toMatch(
        /chatroom machine breakout-credential set --provider opencode/
      );
    }
  });

  it('never lets an SDK OpenCode or Pi provider key cross, even for an opencode harness', () => {
    const env = buildBreakoutExecEnv(
      input({
        harness: 'opencode-sdk',
        sdkEnv: {
          OPENCODE_API_KEY: 'sdk-leak',
          OPENCODE_GO_API_KEY: 'sdk-leak',
          PI_API_KEY: 'sdk-leak',
          PI_CODING_AGENT_DIR: '/host/pi',
        },
        credentials: { opencode: OPENCODE_CREDENTIAL },
      })
    );

    expect(env.names).not.toContain('OPENCODE_GO_API_KEY');
    expect(env.names).not.toContain('PI_API_KEY');
    expect(env.names).not.toContain('PI_CODING_AGENT_DIR');
    expect(env.values.OPENCODE_API_KEY).toBe('sk-opencode-SECRET');
    expect(Object.values(env.values)).not.toContain('sdk-leak');
  });

  it('carries exactly one provider variable for each supported harness', () => {
    const credentials = { anthropic: CLAUDE_CREDENTIAL, opencode: OPENCODE_CREDENTIAL };
    for (const harness of ['claude-sdk', 'opencode-sdk', 'pi-sdk'] as const) {
      const env = buildBreakoutExecEnv(input({ harness, credentials, sdkEnv: HOSTILE_SDK_ENV }));
      expect(providerVariablesIn(env.names)).toHaveLength(1);
    }
  });

  it('never puts a secret value in the names the docker argv carries', () => {
    const credentials = { anthropic: CLAUDE_CREDENTIAL, opencode: OPENCODE_CREDENTIAL };
    const env = buildBreakoutExecEnv(input({ harness: 'pi-sdk', credentials }));

    expect(env.names.every((name) => !name.includes('SECRET'))).toBe(true);
    expect(Object.keys(env.values).sort()).toEqual([...env.names].sort());
  });
});
