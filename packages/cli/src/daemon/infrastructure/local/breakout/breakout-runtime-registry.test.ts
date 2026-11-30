import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getFunctionName } from 'convex/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BreakoutRuntimeError } from './breakout-errors.js';
import {
  createBreakoutRuntimeRegistry,
  type BreakoutRuntimeSpec,
} from './breakout-runtime-registry.js';
import { createFakeDockerCli, type FakeDockerCli } from './testing/fake-docker-cli.js';
import type { BreakoutCredentials } from '../../../../infrastructure/breakout/breakout-credential-store.js';
import { asConvexSessionId } from '../../../entry/daemon-types.js';

const CREDENTIAL = { kind: 'oauth_token' as const, secret: 'sk-ant-oat-SECRET', updatedAt: 1 };
const OPENCODE = { kind: 'api_key' as const, secret: 'sk-opencode-SECRET', updatedAt: 2 };

let home: string;

beforeEach(async () => {
  home = await fs.mkdtemp(join(tmpdir(), 'breakout-registry-test-'));
});

afterEach(async () => {
  await fs.rm(home, { recursive: true, force: true });
});

function liveSpec(overrides: Partial<BreakoutRuntimeSpec> = {}): BreakoutRuntimeSpec {
  return {
    chatroomId: 'room1',
    parentChatroomId: 'parent1',
    lifecycle: 'running',
    generation: 1,
    containerName: 'chatroom-breakout-room1',
    seed: { workingDir: '/parent/repo', workspaceId: 'ws1' },
    ...overrides,
  };
}

interface Harness {
  registry: ReturnType<typeof createBreakoutRuntimeRegistry>;
  query: ReturnType<typeof vi.fn>;
  mutation: ReturnType<typeof vi.fn>;
  ensureGatewayStarted: ReturnType<typeof vi.fn>;
  docker: FakeDockerCli;
}

function setup(options: {
  spec?: BreakoutRuntimeSpec | null;
  credentials?: BreakoutCredentials;
  convexUrl?: string;
  sessionIds?: string[];
  ensureGatewayStarted?: () => Promise<{ containerUrl: string }>;
  docker?: FakeDockerCli;
}): Harness {
  const docker = options.docker ?? createFakeDockerCli();
  const credentials = options.credentials ?? { anthropic: CREDENTIAL };
  const spec = options.spec === undefined ? liveSpec() : options.spec;
  const sessionIds = [...(options.sessionIds ?? ['session-1'])];
  const query = vi.fn(async (endpoint: unknown) =>
    getFunctionName(endpoint as never) === 'breakoutRooms:getBreakoutRuntimeSpec' ? spec : null
  );
  const mutation = vi.fn(async () => ({ sessionId: sessionIds.shift() ?? 'session-x' }));
  const ensureGatewayStarted = vi.fn(
    options.ensureGatewayStarted ??
      (async () => ({ containerUrl: 'http://host.docker.internal:41000' }))
  );
  const registry = createBreakoutRuntimeRegistry({
    machineId: 'machine-1',
    sessionId: asConvexSessionId('daemon-session'),
    convexUrl: options.convexUrl ?? 'http://127.0.0.1:3210',
    backend: { query, mutation } as never,
    docker,
    cliVersion: '1.2.3',
    gateway: { ensureStarted: ensureGatewayStarted },
    env: {},
    homeDir: home,
    hostUid: 501,
    hostGid: 20,
    readCredentials: async () => credentials,
  });
  return { registry, query, mutation, ensureGatewayStarted, docker };
}

describe('breakout runtime registry', () => {
  it('resolves no target for a host directory and never calls the backend', async () => {
    const { registry, query, mutation } = setup({});

    await expect(registry.resolve('room1', '/tmp/not-a-room')).resolves.toBeNull();

    expect(query).not.toHaveBeenCalled();
    expect(mutation).not.toHaveBeenCalled();
  });

  it('recognises a room workspace under the breakout root but not the rooms root itself', () => {
    const { registry } = setup({});

    expect(
      registry.isUnderBreakoutRoot(
        join(home, '.chatroom', 'breakout', 'rooms', 'room1', 'workspace')
      )
    ).toBe(true);
    expect(registry.isUnderBreakoutRoot(join(home, '.chatroom', 'breakout', 'rooms'))).toBe(false);
  });

  it('refuses a room the backend does not know', async () => {
    const { registry } = setup({ spec: null });

    await expect(
      registry.resolve('room1', join(home, '.chatroom/breakout/rooms/room1/workspace'))
    ).rejects.toMatchObject({
      code: 'BREAKOUT_ROOM_RETIRED',
    });
  });

  it('refuses a retired room', async () => {
    const { registry } = setup({ spec: liveSpec({ lifecycle: 'retired' }) });

    await expect(
      registry.resolve('room1', join(home, '.chatroom/breakout/rooms/room1/workspace'))
    ).rejects.toBeInstanceOf(BreakoutRuntimeError);
    await expect(
      registry.resolve('room1', join(home, '.chatroom/breakout/rooms/room1/workspace'))
    ).rejects.toMatchObject({
      code: 'BREAKOUT_ROOM_RETIRED',
    });
  });

  it('resolves with whatever provider credentials the machine has', async () => {
    const { registry, mutation } = setup({ credentials: { opencode: OPENCODE } });

    const target = await registry.resolve(
      'room1',
      join(home, '.chatroom/breakout/rooms/room1/workspace')
    );

    expect(target?.credentials).toEqual({ opencode: OPENCODE });
    expect(mutation).toHaveBeenCalledTimes(1);
  });

  it('resolves a room target even with no credentials; the harness refuses at exec time', async () => {
    const { registry } = setup({ credentials: {} });

    const target = await registry.resolve(
      'room1',
      join(home, '.chatroom/breakout/rooms/room1/workspace')
    );

    expect(target).not.toBeNull();
    expect(target?.credentials).toEqual({});
  });

  it('returns the room target with a mint-once session recorded at mode 0600', async () => {
    const { registry, mutation } = setup({});
    const workspace = join(home, '.chatroom', 'breakout', 'rooms', 'room1', 'workspace');

    const target = await registry.resolve('room1', workspace);

    expect(target).toMatchObject({
      chatroomId: 'room1',
      containerName: 'chatroom-breakout-room1',
      hostWorkspaceDir: workspace,
      breakoutSessionId: 'session-1',
      containerConvexUrl: 'http://host.docker.internal:3210',
      gatewayUrl: 'http://host.docker.internal:41000',
      credentials: { anthropic: CREDENTIAL },
    });
    expect(mutation).toHaveBeenCalledTimes(1);

    const runtimePath = join(home, '.chatroom', 'breakout', 'rooms', 'room1', 'runtime.json');
    const stat = await fs.stat(runtimePath);
    expect(stat.mode & 0o777).toBe(0o600);
    expect(JSON.parse(await fs.readFile(runtimePath, 'utf8'))).toMatchObject({
      sessionId: 'session-1',
      generation: 1,
    });
  });

  it('reuses the recorded session while the generation is unchanged', async () => {
    const { registry, mutation } = setup({});
    const workspace = join(home, '.chatroom', 'breakout', 'rooms', 'room1', 'workspace');

    await registry.resolve('room1', workspace);
    const second = await registry.resolve('room1', workspace);

    expect(second?.breakoutSessionId).toBe('session-1');
    expect(mutation).toHaveBeenCalledTimes(1);
  });

  it('mints a new session when the generation is bumped and records it', async () => {
    const query = vi.fn();
    const mutation = vi
      .fn()
      .mockResolvedValueOnce({ sessionId: 'session-1' })
      .mockResolvedValueOnce({ sessionId: 'session-2' });
    let generation = 1;
    query.mockImplementation(async (endpoint: unknown) =>
      getFunctionName(endpoint as never) === 'breakoutRooms:getBreakoutRuntimeSpec'
        ? liveSpec({ generation })
        : null
    );
    const registry = createBreakoutRuntimeRegistry({
      machineId: 'machine-1',
      sessionId: asConvexSessionId('daemon-session'),
      convexUrl: 'http://127.0.0.1:3210',
      backend: { query, mutation } as never,
      docker: createFakeDockerCli(),
      cliVersion: '1.2.3',
      gateway: {
        ensureStarted: async () => ({ containerUrl: 'http://host.docker.internal:41000' }),
      },
      env: {},
      homeDir: home,
      readCredentials: async () => ({ anthropic: CREDENTIAL }),
    });
    const workspace = join(home, '.chatroom', 'breakout', 'rooms', 'room1', 'workspace');

    await registry.resolve('room1', workspace);
    generation = 2;
    const bumped = await registry.resolve('room1', workspace);

    expect(bumped?.breakoutSessionId).toBe('session-2');
    expect(mutation).toHaveBeenCalledTimes(2);
    const record = JSON.parse(
      await fs.readFile(
        join(home, '.chatroom', 'breakout', 'rooms', 'room1', 'runtime.json'),
        'utf8'
      )
    );
    expect(record).toMatchObject({ sessionId: 'session-2', generation: 2 });
  });

  it('never forwards the production Convex URL into the container', async () => {
    const { registry } = setup({ convexUrl: 'https://chatroom-cloud.duskfare.com' });

    const target = await registry.resolve(
      'room1',
      join(home, '.chatroom', 'breakout', 'rooms', 'room1', 'workspace')
    );

    expect(target?.containerConvexUrl).toBeNull();
  });

  it('refuses to mint a session for a retired room and writes no file', async () => {
    const { registry, mutation } = setup({ spec: liveSpec({ lifecycle: 'retired' }) });

    await expect(registry.ensureSession('room1')).rejects.toMatchObject({
      code: 'BREAKOUT_ROOM_RETIRED',
    });

    expect(mutation).not.toHaveBeenCalled();
    await expect(
      fs.stat(join(home, '.chatroom', 'breakout', 'rooms', 'room1', 'runtime.json'))
    ).rejects.toThrow();
  });

  it('clears the recorded session and is a no-op when none is recorded', async () => {
    const { registry } = setup({});
    const runtimePath = join(home, '.chatroom', 'breakout', 'rooms', 'room1', 'runtime.json');

    await expect(registry.clearSession('room1')).resolves.toBeUndefined();
    await registry.ensureSession('room1');
    await expect(fs.stat(runtimePath)).resolves.toBeDefined();

    await registry.clearSession('room1');
    await expect(fs.stat(runtimePath)).rejects.toThrow();
  });

  it('refuses to start a container over a workspace that was never seeded', async () => {
    const docker = createFakeDockerCli();
    const query = vi.fn(async (endpoint: unknown) =>
      getFunctionName(endpoint as never) === 'breakoutRooms:getBreakoutRuntimeSpec'
        ? liveSpec()
        : null
    );
    const mutation = vi.fn(async () => ({ sessionId: 'session-1' }));
    const registry = createBreakoutRuntimeRegistry({
      machineId: 'machine-1',
      sessionId: asConvexSessionId('daemon-session'),
      convexUrl: 'http://127.0.0.1:3210',
      backend: { query, mutation } as never,
      docker,
      cliVersion: '1.2.3',
      gateway: {
        ensureStarted: async () => ({ containerUrl: 'http://host.docker.internal:41000' }),
      },
      env: {},
      homeDir: home,
      readCredentials: async () => ({ anthropic: CREDENTIAL }),
    });

    const target = await registry.resolve(
      'room1',
      join(home, '.chatroom', 'breakout', 'rooms', 'room1', 'workspace')
    );

    await expect(target!.ensureRunning()).rejects.toMatchObject({
      code: 'BREAKOUT_CONTAINER_START_FAILED',
    });
    expect(docker.calls).toHaveLength(0);
  });

  it('matches only the session it recorded for the room', async () => {
    const { registry } = setup({});
    await registry.ensureSession('room1');

    await expect(registry.matchesRecordedSession('room1', 'session-1')).resolves.toBe(true);
    await expect(registry.matchesRecordedSession('room1', 'session-2')).resolves.toBe(false);
    await expect(registry.matchesRecordedSession('room1', '')).resolves.toBe(false);
  });

  it('matches no session for another room', async () => {
    const { registry } = setup({});
    await registry.ensureSession('room1');

    await expect(registry.matchesRecordedSession('room2', 'session-1')).resolves.toBe(false);
  });

  it('matches no session when no record was ever written', async () => {
    const { registry } = setup({});

    await expect(registry.matchesRecordedSession('room1', 'session-1')).resolves.toBe(false);
  });

  describe('opencodeHostPort', () => {
    const workspace = () => join(home, '.chatroom', 'breakout', 'rooms', 'room1', 'workspace');

    it('returns the published loopback port and memoises it per target', async () => {
      const docker = createFakeDockerCli({
        respond: (args) => (args[0] === 'port' ? { stdout: '127.0.0.1:54321\n' } : undefined),
      });
      const { registry } = setup({ docker });
      const target = await registry.resolve('room1', workspace());

      await expect(target!.opencodeHostPort()).resolves.toBe(54321);
      await expect(target!.opencodeHostPort()).resolves.toBe(54321);

      expect(docker.calls.filter((call) => call.args[0] === 'port')).toHaveLength(1);
    });

    it('refuses with a re-provision message when the container publishes no OpenCode port', async () => {
      const docker = createFakeDockerCli({
        respond: (args) => (args[0] === 'port' ? { stdout: '' } : undefined),
      });
      const { registry } = setup({ docker });
      const target = await registry.resolve('room1', workspace());

      const failure = target!.opencodeHostPort();
      await expect(failure).rejects.toBeInstanceOf(BreakoutRuntimeError);
      await expect(failure).rejects.toMatchObject({ code: 'BREAKOUT_CONTAINER_START_FAILED' });
      await expect(failure).rejects.toThrow(/publishes no OpenCode port/);
      await expect(failure).rejects.toThrow(/create it again/);
    });
  });

  it('starts the gateway and refuses a target when it cannot start', async () => {
    const { registry } = setup({
      ensureGatewayStarted: async () => {
        throw new BreakoutRuntimeError(
          'BREAKOUT_GATEWAY_UNAVAILABLE',
          'Cannot resolve the Docker bridge gateway'
        );
      },
    });
    const workspace = join(home, '.chatroom', 'breakout', 'rooms', 'room1', 'workspace');

    await expect(registry.resolve('room1', workspace)).rejects.toMatchObject({
      code: 'BREAKOUT_GATEWAY_UNAVAILABLE',
    });
  });

  it('does not try to start the gateway for a host directory', async () => {
    const { registry, ensureGatewayStarted } = setup({});

    await expect(registry.resolve('room1', '/tmp/not-a-room')).resolves.toBeNull();

    expect(ensureGatewayStarted).not.toHaveBeenCalled();
  });
});
