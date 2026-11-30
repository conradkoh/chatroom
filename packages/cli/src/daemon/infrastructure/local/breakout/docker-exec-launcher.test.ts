import { describe, expect, it } from 'vitest';

import type { BreakoutExecTarget } from './breakout-exec-target.js';
import { createDockerExecClaudeSpawner, createDockerExecSpawner } from './docker-exec-launcher.js';
import { createFakeDockerCli } from './testing/fake-docker-cli.js';

const WORKSPACE = '/home/u/.chatroom/breakout/rooms/room1/workspace';
const SECRET = 'sk-ant-oat-SECRET';
const OPENCODE_SECRET = 'sk-opencode-SECRET';

function target(overrides: Partial<BreakoutExecTarget> = {}): BreakoutExecTarget {
  return {
    chatroomId: 'room1',
    containerName: 'chatroom-breakout-room1',
    hostWorkspaceDir: WORKSPACE,
    ensureRunning: async () => undefined,
    credentials: { anthropic: { kind: 'oauth_token', secret: SECRET, updatedAt: 1 } },
    breakoutSessionId: 'session-abc',
    containerConvexUrl: 'http://host.docker.internal:3210',
    gatewayUrl: 'http://host.docker.internal:41000',
    opencodeHostPort: async () => 54321,
    ...overrides,
  };
}

function spawnOptions(overrides: Record<string, unknown> = {}) {
  return {
    command: '/host/claude',
    args: ['--output-format', 'stream-json'],
    cwd: `${WORKSPACE}/src/app`,
    env: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: '9000', ANTHROPIC_API_KEY: 'leak' },
    signal: new AbortController().signal,
    ...overrides,
  } as Parameters<ReturnType<typeof createDockerExecClaudeSpawner>>[0];
}

describe('createDockerExecClaudeSpawner', () => {
  it('builds a docker exec argv that carries env names only, never a value', () => {
    const docker = createFakeDockerCli();
    const spawn = createDockerExecClaudeSpawner(docker, target());

    spawn(spawnOptions());

    const argv = docker.spawns[0]!.args;
    expect(argv.slice(0, 5)).toEqual(['exec', '-i', '-w', '/workspace/src/app', '-e']);
    expect(argv).toContain('CLAUDE_CODE_OAUTH_TOKEN');
    expect(argv).toContain('CLAUDE_CODE_MAX_OUTPUT_TOKENS');
    expect(argv.every((arg) => !arg.startsWith('CLAUDE_CODE_OAUTH_TOKEN='))).toBe(true);
    expect(argv.every((arg) => !arg.startsWith('ANTHROPIC_API_KEY='))).toBe(true);
    expect(argv.some((arg) => arg.includes('sk-ant-'))).toBe(false);
    expect(argv).not.toContain('ANTHROPIC_API_KEY');
    expect(argv).toContain('CHATROOM_BREAKOUT_GATEWAY_URL');
    expect(argv.every((arg) => !arg.startsWith('CHATROOM_BREAKOUT_GATEWAY_URL='))).toBe(true);
  });

  it('places the container, the exec helper, a uuid, the separator, the claude binary and the SDK args in order', () => {
    const docker = createFakeDockerCli();
    const spawn = createDockerExecClaudeSpawner(docker, target());

    spawn(spawnOptions());

    const argv = docker.spawns[0]!.args;
    const tail = argv.slice(argv.indexOf('chatroom-breakout-room1'));
    expect(tail[0]).toBe('chatroom-breakout-room1');
    expect(tail[1]).toBe('/usr/local/bin/chatroom-exec');
    expect(tail[2]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(tail.slice(3)).toEqual([
      '--',
      '/usr/local/bin/claude',
      '--output-format',
      'stream-json',
    ]);
  });

  it('keeps the credential and the room session only in the docker client environment', () => {
    const docker = createFakeDockerCli();
    const spawn = createDockerExecClaudeSpawner(docker, target());

    spawn(spawnOptions());

    const clientEnv = docker.spawns[0]!.env!;
    expect(clientEnv.CLAUDE_CODE_OAUTH_TOKEN).toBe(SECRET);
    expect(clientEnv).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(clientEnv.CHATROOM_BREAKOUT_SESSION).toBe('session-abc');
    expect(clientEnv.CHATROOM_BREAKOUT_GATEWAY_URL).toBe('http://host.docker.internal:41000');
  });

  it('maps the SDK cwd under /workspace', () => {
    const docker = createFakeDockerCli();
    const spawn = createDockerExecClaudeSpawner(docker, target());

    spawn(spawnOptions({ cwd: WORKSPACE }));

    expect(docker.spawns[0]!.args.slice(0, 4)).toEqual(['exec', '-i', '-w', '/workspace']);
  });

  it('defaults the working directory to /workspace when the SDK gives none', () => {
    const docker = createFakeDockerCli();
    const spawn = createDockerExecClaudeSpawner(docker, target());

    spawn(spawnOptions({ cwd: undefined }));

    expect(docker.spawns[0]!.args.slice(0, 4)).toEqual(['exec', '-i', '-w', '/workspace']);
  });

  it('refuses a working directory outside the room workspace', () => {
    const docker = createFakeDockerCli();
    const spawn = createDockerExecClaudeSpawner(docker, target());

    expect(() => spawn(spawnOptions({ cwd: '/tmp' }))).toThrow(/outside/);
    expect(docker.spawns).toHaveLength(0);
  });

  it('kills the container-side process too when the SDK kills the client', () => {
    const docker = createFakeDockerCli();
    const spawn = createDockerExecClaudeSpawner(docker, target());

    const child = spawn(spawnOptions()) as unknown as { kill(signal: string): boolean };
    child.kill('SIGTERM');

    const argv = docker.spawns[0]!.args;
    const execId = argv[argv.indexOf('/usr/local/bin/chatroom-exec') + 1];
    const killCall = docker.calls.find(
      (call) => call.args[0] === 'exec' && call.args.includes('/usr/local/bin/chatroom-exec-kill')
    );
    expect(killCall?.args).toEqual([
      'exec',
      'chatroom-breakout-room1',
      '/usr/local/bin/chatroom-exec-kill',
      execId,
      'SIGTERM',
    ]);
  });

  it('runs an opencode-sdk turn whose only provider variable is OPENCODE_API_KEY', () => {
    const docker = createFakeDockerCli();
    createDockerExecSpawner(
      docker,
      target({
        credentials: {
          anthropic: { kind: 'api_key', secret: SECRET, updatedAt: 1 },
          opencode: { kind: 'api_key', secret: OPENCODE_SECRET, updatedAt: 2 },
        },
      }),
      {
        harness: 'opencode-sdk',
        argv: ['opencode', 'serve', '--hostname', '0.0.0.0', '--port', '4096'],
      }
    );

    const call = docker.spawns[0]!;
    const providerNames = call.args.filter((arg) =>
      [
        'OPENCODE_API_KEY',
        'OPENCODE_GO_API_KEY',
        'PI_API_KEY',
        'ANTHROPIC_API_KEY',
        'CLAUDE_CODE_OAUTH_TOKEN',
      ].includes(arg)
    );
    expect(providerNames).toEqual(['OPENCODE_API_KEY']);
    expect(call.args.some((arg) => arg.includes(OPENCODE_SECRET))).toBe(false);
    expect(call.args.some((arg) => arg.includes(SECRET))).toBe(false);
    expect(call.env!.OPENCODE_API_KEY).toBe(OPENCODE_SECRET);
    expect(call.env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(call.env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN');

    const tail = call.args.slice(call.args.indexOf('chatroom-breakout-room1'));
    expect(tail[1]).toBe('/usr/local/bin/chatroom-exec');
    expect(tail.slice(3)).toEqual([
      '--',
      'opencode',
      'serve',
      '--hostname',
      '0.0.0.0',
      '--port',
      '4096',
    ]);
  });
});
