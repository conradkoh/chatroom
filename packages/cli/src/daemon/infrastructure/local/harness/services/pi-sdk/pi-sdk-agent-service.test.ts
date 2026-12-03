import { EventEmitter } from 'node:events';

import { Effect } from 'effect';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

import { PI_BINARY } from './pi-room-rpc.js';
import { PiSdkAgentService } from './pi-sdk-agent-service.js';
import type { PiSdkAgentServiceDeps } from './pi-sdk-agent-service.js';
import type { BreakoutExecTarget } from '../../../breakout/breakout-exec-target.js';
import { getBreakoutWorkspaceDir } from '../../../breakout/breakout-paths.js';
import {
  createFakeDockerCli,
  type FakeDockerCli,
} from '../../../breakout/testing/fake-docker-cli.js';
import type { SpawnOptions } from '../remote-agent-service.js';
import { createSpawnPrompt } from '../spawn-prompt.js';
import type { TurnCompletionResult } from '../turn-completion.js';

const mockCreateAgentSession = vi.fn();
const mockModelRuntimeCreate = vi.fn();

type FakeModel = {
  provider: string;
  id: string;
  reasoning?: boolean;
  thinkingLevelMap?: Record<string, string | null>;
};

/** The real `opencode-go/deepseek-v4.1-flash` catalog entry shape. */
const DEEPSEEK_V41_FLASH: FakeModel = {
  provider: 'opencode-go',
  id: 'deepseek-v4.1-flash',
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
};

const BIG_PICKLE: FakeModel = { provider: 'opencode', id: 'big-pickle', reasoning: false };

/** Minimal ModelRuntime stand-in: every model is both available and resolvable. */
function makeModelRuntime(models: FakeModel[]) {
  return {
    getAvailable: vi.fn(async () => models),
    getModels: vi.fn(() => models),
    getModel: vi.fn((provider: string, modelId: string) =>
      models.find((m) => m.provider === provider && m.id === modelId)
    ),
  };
}

vi.mock('./pi-sdk-package.js', () => ({
  importBundledPiSdk: vi.fn(async () => ({
    ModelRuntime: {
      create: (...args: unknown[]) => mockModelRuntimeCreate(...args),
    },
    createAgentSession: (...args: unknown[]) => mockCreateAgentSession(...args),
    DefaultResourceLoader: vi.fn().mockImplementation(function DefaultResourceLoader() {
      return { reload: vi.fn().mockResolvedValue(undefined) };
    }),
    getAgentDir: vi.fn(() => '/tmp/agent'),
    SessionManager: {
      create: vi.fn().mockReturnValue({}),
    },
  })),
  formatPiSdkLoadError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
  getBundledPiSdkVersion: vi.fn(() => '0.55.0'),
}));

function makeFakeChild(pid = 99) {
  const child = new EventEmitter() as EventEmitter & {
    pid: number;
    kill: ReturnType<typeof vi.fn>;
  };
  child.pid = pid;
  child.kill = vi.fn();
  return child;
}

function stubAgentSession() {
  return {
    sessionId: 'pi-session-1',
    prompt: vi.fn().mockImplementation(() => new Promise(() => {})),
    subscribe: vi.fn().mockReturnValue(() => {}),
    abort: vi.fn().mockResolvedValue(undefined),
    dispose: vi.fn(),
  };
}

describe('PiSdkAgentService', () => {
  beforeEach(() => {
    mockCreateAgentSession.mockReset();
    mockCreateAgentSession.mockResolvedValue({ session: stubAgentSession() });
    mockModelRuntimeCreate.mockReset();
    mockModelRuntimeCreate.mockResolvedValue(makeModelRuntime([BIG_PICKLE]));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('listModels expands thinking levels per model from the model runtime', async () => {
    mockModelRuntimeCreate.mockResolvedValue(makeModelRuntime([DEEPSEEK_V41_FLASH, BIG_PICKLE]));
    const service = new PiSdkAgentService();

    await expect(service.listModels()).resolves.toEqual([
      'opencode-go/deepseek-v4.1-flash',
      'opencode-go/deepseek-v4.1-flash[thinking=low]',
      'opencode-go/deepseek-v4.1-flash[thinking=high]',
      'opencode-go/deepseek-v4.1-flash[thinking=max]',
      'opencode/big-pickle',
    ]);
  });

  it('listModels returns [] when ModelRuntime.create rejects', async () => {
    mockModelRuntimeCreate.mockRejectedValue(new Error('catalog fetch failed'));
    const service = new PiSdkAgentService();

    await expect(service.listModels()).resolves.toEqual([]);
  });

  it('isInstalled is true when at least one model is available', async () => {
    const service = new PiSdkAgentService();

    await expect(service.isInstalled()).resolves.toBe(true);
  });

  it('offers pi-sdk rooms without host Pi auth: the room image runs Pi', async () => {
    mockModelRuntimeCreate.mockResolvedValue(makeModelRuntime([]));
    const service = new PiSdkAgentService();

    await expect(service.isInstalled()).resolves.toBe(true);
  });

  it('offers pi-sdk rooms even when the host catalog cannot load', async () => {
    mockModelRuntimeCreate.mockRejectedValue(new Error('catalog fetch failed'));
    const service = new PiSdkAgentService();

    await expect(service.isInstalled()).resolves.toBe(true);
  });

  it('reports pi-sdk installed for the machine report without host Pi auth', async () => {
    mockModelRuntimeCreate.mockResolvedValue(makeModelRuntime([]));
    const service = new PiSdkAgentService();

    await expect(Effect.runPromise(service.detectInstallationEffect())).resolves.toEqual({
      _tag: 'Installed',
    });
  });

  it('passes the model runtime to createAgentSession on spawn', async () => {
    const service = new PiSdkAgentService({
      execSync: vi.fn(),
      spawn: vi.fn().mockReturnValue(makeFakeChild()),
      kill: vi.fn(),
    });

    await service.spawn({
      workingDir: '/tmp',
      systemPrompt: 'sys',
      prompt: createSpawnPrompt('hello'),
      model: 'opencode/big-pickle',
      context: { machineId: 'm', chatroomId: 'c', role: 'builder' },
      resolvedConvexUrl: 'http://localhost:3210',
    });

    const runtime = await mockModelRuntimeCreate.mock.results[0]?.value;
    expect(mockCreateAgentSession).toHaveBeenCalledWith(
      expect.objectContaining({ modelRuntime: runtime })
    );
  });

  it('refuses a main-room turn with no Pi provider on this machine, naming the remedy', async () => {
    mockModelRuntimeCreate.mockResolvedValue(makeModelRuntime([]));
    const spawnFn = vi.fn().mockReturnValue(makeFakeChild());
    const service = new PiSdkAgentService({
      execSync: vi.fn(),
      spawn: spawnFn,
      kill: vi.fn(),
      breakoutTargets: { resolve: async () => null },
    });

    const error = await service
      .spawn({
        workingDir: '/tmp',
        systemPrompt: 'sys',
        prompt: createSpawnPrompt('hello'),
        model: 'opencode/big-pickle',
        context: { machineId: 'm', chatroomId: 'c', role: 'builder' },
        resolvedConvexUrl: 'http://localhost:3210',
      })
      .then(
        () => undefined,
        (err: unknown) => err
      );

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/main-room pi-sdk/);
    expect((error as Error).message).toMatch(/pi auth login/);
    expect(spawnFn).not.toHaveBeenCalled();
    expect(mockCreateAgentSession).not.toHaveBeenCalled();
  });

  it('refuses a main-room turn when the host catalog cannot load', async () => {
    mockModelRuntimeCreate.mockRejectedValue(new Error('catalog fetch failed'));
    const spawnFn = vi.fn().mockReturnValue(makeFakeChild());
    const service = new PiSdkAgentService({
      execSync: vi.fn(),
      spawn: spawnFn,
      kill: vi.fn(),
      breakoutTargets: { resolve: async () => null },
    });

    await expect(
      service.spawn({
        workingDir: '/tmp',
        systemPrompt: 'sys',
        prompt: createSpawnPrompt('hello'),
        model: 'opencode/big-pickle',
        context: { machineId: 'm', chatroomId: 'c', role: 'builder' },
        resolvedConvexUrl: 'http://localhost:3210',
      })
    ).rejects.toThrow(/catalog fetch failed/);
    expect(spawnFn).not.toHaveBeenCalled();
    expect(mockCreateAgentSession).not.toHaveBeenCalled();
  });

  it('forwards thinkingLevel from bracket model syntax on spawn', async () => {
    const spawnFn = vi.fn().mockReturnValue(makeFakeChild());
    const service = new PiSdkAgentService({
      execSync: vi.fn(),
      spawn: spawnFn,
      kill: vi.fn(),
    });

    await service.spawn({
      workingDir: '/tmp',
      systemPrompt: 'sys',
      prompt: createSpawnPrompt('hello'),
      model: 'opencode/big-pickle[thinking=high]',
      context: { machineId: 'm', chatroomId: 'c', role: 'builder' },
      resolvedConvexUrl: 'http://localhost:3210',
    });

    expect(mockCreateAgentSession).toHaveBeenCalledWith(
      expect.objectContaining({
        model: expect.objectContaining({ provider: 'opencode', id: 'big-pickle' }),
        thinkingLevel: 'high',
      })
    );
  });

  it('forwards thinkingLevel=max from bracket model syntax on spawn', async () => {
    mockModelRuntimeCreate.mockResolvedValue(makeModelRuntime([DEEPSEEK_V41_FLASH]));
    const spawnFn = vi.fn().mockReturnValue(makeFakeChild());
    const service = new PiSdkAgentService({
      execSync: vi.fn(),
      spawn: spawnFn,
      kill: vi.fn(),
    });

    await service.spawn({
      workingDir: '/tmp',
      systemPrompt: 'sys',
      prompt: createSpawnPrompt('hello'),
      model: 'opencode-go/deepseek-v4.1-flash[thinking=max]',
      context: { machineId: 'm', chatroomId: 'c', role: 'builder' },
      resolvedConvexUrl: 'http://localhost:3210',
    });

    expect(mockCreateAgentSession).toHaveBeenCalledWith(
      expect.objectContaining({
        model: expect.objectContaining({
          provider: 'opencode-go',
          id: 'deepseek-v4.1-flash',
        }),
        thinkingLevel: 'max',
      })
    );
  });

  it('settles a prompt that resolves after a provider error as failed, not completed', async () => {
    const agentSession = stubAgentSession();
    const sessionListeners: ((event: unknown) => void)[] = [];
    agentSession.subscribe.mockImplementation((listener: (event: unknown) => void) => {
      sessionListeners.push(listener);
      return () => {};
    });
    agentSession.prompt.mockImplementation(async () => {
      // Provider rejects the request: the assistant message ends in error, then the prompt resolves.
      sessionListeners[0]?.({
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [],
          stopReason: 'error',
          errorMessage: 'provider 400',
        },
      });
    });
    mockCreateAgentSession.mockResolvedValue({ session: agentSession });
    const service = new PiSdkAgentService({
      execSync: vi.fn(),
      spawn: vi.fn().mockReturnValue(makeFakeChild()),
      kill: vi.fn(),
    });

    const handle = await service.spawn({
      workingDir: '/tmp',
      systemPrompt: 'sys',
      prompt: createSpawnPrompt('hello'),
      model: 'opencode/big-pickle',
      context: { machineId: 'm', chatroomId: 'c', role: 'builder' },
      resolvedConvexUrl: 'http://localhost:3210',
    });
    const results: TurnCompletionResult[] = [];
    expect(handle.onTurnResult).toBeDefined();
    handle.onTurnResult?.((result) => results.push(result));

    await vi.waitFor(() => expect(results).toHaveLength(1));
    expect(results[0]).toMatchObject({
      status: 'failed',
      source: 'pi-sdk.prompt.resolved',
      error: 'provider 400',
    });
  });
});

const ROOM_WORKSPACE = '/home/u/.chatroom/breakout/rooms/c1/workspace';
const ROOM_SECRET = 'sk-oc-room';
const ANTHROPIC_SECRET = 'sk-ant-oat-room';
const CONTAINER = 'chatroom-breakout-c1';
const EXEC_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ROOM_SPAWN_CONTEXT = { machineId: 'm', chatroomId: 'c1', role: 'builder' };

function roomTarget(overrides: Partial<BreakoutExecTarget> = {}): BreakoutExecTarget {
  return {
    chatroomId: 'c1',
    containerName: CONTAINER,
    hostWorkspaceDir: ROOM_WORKSPACE,
    ensureRunning: vi.fn(async () => undefined),
    credentials: {
      opencode: { kind: 'api_key', secret: ROOM_SECRET, updatedAt: 1 },
      anthropic: { kind: 'oauth_token', secret: ANTHROPIC_SECRET, updatedAt: 1 },
    },
    breakoutSessionId: 'session-1',
    containerConvexUrl: null,
    gatewayUrl: 'http://host.docker.internal:41000',
    opencodeHostPort: vi.fn(async () => 54321),
    ...overrides,
  };
}

function piSpawnOptions(overrides: Partial<SpawnOptions> = {}): SpawnOptions {
  return {
    workingDir: ROOM_WORKSPACE,
    systemPrompt: 'you are a helpful builder',
    prompt: createSpawnPrompt('do the thing'),
    model: 'opencode-go/deepseek-v4.1-flash[thinking=high]',
    context: ROOM_SPAWN_CONTEXT,
    resolvedConvexUrl: 'http://test:3210',
    ...overrides,
  };
}

/** A `kill` that lets `super.stop` finish at once: the group signal lands, the poll sees ESRCH. */
function exitingKill() {
  return vi
    .fn()
    .mockImplementationOnce(() => undefined)
    .mockImplementationOnce(() => {
      throw new Error('ESRCH');
    });
}

/** The `docker exec` child's stdin records and a way to answer like Pi's stdout. */
function attachRoomChild(docker: FakeDockerCli) {
  const child = docker.children[0]!;
  let written = '';
  child.stdin.on('data', (chunk: Buffer) => {
    written += chunk.toString();
  });
  const sent = () =>
    written
      .split('\n')
      .filter((record) => record.length > 0)
      .map((record) => JSON.parse(record) as Record<string, unknown>);
  const print = (record: unknown) =>
    child.stdout.emit('data', Buffer.from(`${JSON.stringify(record)}\n`));
  return { child, sent, print };
}

/** Spawns into the room and answers the startup `get_state` the way Pi answers it. */
async function spawnIntoRoom(options?: {
  target?: BreakoutExecTarget | undefined;
  breakoutTargets?: PiSdkAgentServiceDeps['breakoutTargets'];
  spawnOptions?: Partial<SpawnOptions> | undefined;
  docker?: FakeDockerCli | undefined;
}) {
  const docker = options?.docker ?? createFakeDockerCli();
  const target = options?.target ?? roomTarget();
  const hostSpawn = vi.fn();
  const service = new PiSdkAgentService({
    execSync: vi.fn(),
    spawn: hostSpawn,
    kill: exitingKill(),
    breakoutTargets: options?.breakoutTargets ?? { resolve: async () => target },
    breakoutDocker: docker,
  });
  const spawning = service.spawn(piSpawnOptions(options?.spawnOptions));
  await vi.waitFor(() => expect(docker.children).toHaveLength(1));
  const handle = attachRoomChild(docker);
  // The client wrote `get_state` before the listener attached; buffered stdin arrives asynchronously.
  await vi.waitFor(() => expect(handle.sent().at(-1)?.['type']).toBe('get_state'));
  handle.print({
    id: handle.sent().at(-1)?.['id'],
    type: 'response',
    command: 'get_state',
    success: true,
    data: { sessionId: 'pi-room-1' },
  });
  return { service, docker, target, hostSpawn, ...handle, result: await spawning };
}

describe('pi-sdk system prompt and delivery observation', () => {
  beforeEach(() => {
    mockCreateAgentSession.mockReset();
    mockCreateAgentSession.mockResolvedValue({ session: stubAgentSession() });
    mockModelRuntimeCreate.mockReset();
    mockModelRuntimeCreate.mockResolvedValue(makeModelRuntime([BIG_PICKLE]));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('observes the host system override and the full transport prompt of the accepted turn', async () => {
    const agentSession = stubAgentSession();
    agentSession.prompt.mockResolvedValueOnce(undefined);
    mockCreateAgentSession.mockResolvedValue({ session: agentSession });
    const service = new PiSdkAgentService({
      execSync: vi.fn(),
      spawn: vi.fn().mockReturnValue(makeFakeChild()),
      kill: vi.fn(),
    });
    const onSystemPromptObserved = vi.fn();
    const onDeliveryObserved = vi.fn();

    const result = await service.spawn({
      workingDir: '/tmp',
      systemPrompt: 'you are a helpful builder',
      prompt: createSpawnPrompt('bootstrap'),
      model: 'opencode/big-pickle',
      context: { machineId: 'm', chatroomId: 'c', role: 'builder' },
      resolvedConvexUrl: 'http://localhost:3210',
      deferInitialTurn: true,
      onSystemPromptObserved,
    });

    expect(onSystemPromptObserved).toHaveBeenCalledTimes(1);
    expect(onSystemPromptObserved).toHaveBeenCalledWith({
      observedAt: expect.any(Number),
      body: { kind: 'dedicated_system', text: 'you are a helpful builder' },
    });

    const beforeResume = Date.now();
    await service.resumeTurn(result.pid, 'TASK', onDeliveryObserved);
    await vi.waitFor(() => expect(onDeliveryObserved).toHaveBeenCalledTimes(1));
    const afterSettle = Date.now();

    expect(onDeliveryObserved).toHaveBeenCalledWith({
      text: 'you are a helpful builder\n\nTASK',
      observedAt: expect.any(Number),
    });
    expect(onDeliveryObserved.mock.calls[0]![0].text).toBe(
      agentSession.prompt.mock.calls[0]![0] as string
    );
    expect(onDeliveryObserved.mock.calls[0]![0].observedAt).toBeGreaterThanOrEqual(beforeResume);
    expect(onDeliveryObserved.mock.calls[0]![0].observedAt).toBeLessThanOrEqual(afterSettle);
  });

  it('reports no delivery when the transport prompt rejects, and still surfaces the spawn error', async () => {
    const agentSession = stubAgentSession();
    agentSession.prompt.mockRejectedValueOnce(new Error('provider down'));
    mockCreateAgentSession.mockResolvedValue({ session: agentSession });
    const service = new PiSdkAgentService({
      execSync: vi.fn(),
      spawn: vi.fn().mockReturnValue(makeFakeChild()),
      kill: vi.fn(),
    });
    const onDeliveryObserved = vi.fn();

    const result = await service.spawn({
      workingDir: '/tmp',
      systemPrompt: 'sys',
      prompt: createSpawnPrompt('bootstrap'),
      model: 'opencode/big-pickle',
      context: { machineId: 'm', chatroomId: 'c', role: 'builder' },
      resolvedConvexUrl: 'http://localhost:3210',
      deferInitialTurn: true,
    });
    const onExit = vi.fn();
    result.onExit(onExit);

    await service.resumeTurn(result.pid, 'TASK', onDeliveryObserved);

    await vi.waitFor(() =>
      expect(onExit).toHaveBeenCalledWith(expect.objectContaining({ code: 1 }))
    );
    expect(onDeliveryObserved).not.toHaveBeenCalled();
  });

  it('observes the room --system-prompt after get_state readiness', async () => {
    const onSystemPromptObserved = vi.fn();
    const { result } = await spawnIntoRoom({ spawnOptions: { onSystemPromptObserved } });

    expect(onSystemPromptObserved).toHaveBeenCalledTimes(1);
    expect(onSystemPromptObserved).toHaveBeenCalledWith({
      observedAt: expect.any(Number),
      body: { kind: 'dedicated_system', text: 'you are a helpful builder' },
    });
    expect(result.harnessSessionId).toBe('pi-room-1');
  });

  it('reports nothing when the room get_state fails', async () => {
    const docker = createFakeDockerCli();
    const onSystemPromptObserved = vi.fn();
    const service = new PiSdkAgentService({
      execSync: vi.fn(),
      spawn: vi.fn(),
      kill: exitingKill(),
      breakoutTargets: { resolve: async () => roomTarget() },
      breakoutDocker: docker,
    });

    const spawning = service.spawn(piSpawnOptions({ onSystemPromptObserved }));
    await vi.waitFor(() => expect(docker.children).toHaveLength(1));
    const handle = attachRoomChild(docker);
    await vi.waitFor(() => expect(handle.sent().at(-1)?.['type']).toBe('get_state'));
    handle.print({
      id: handle.sent().at(-1)?.['id'],
      type: 'response',
      command: 'get_state',
      success: false,
      error: 'not ready',
    });

    await expect(spawning).rejects.toThrow(/get_state failed/);
    expect(onSystemPromptObserved).not.toHaveBeenCalled();
  });
});

describe('breakout room targets (pi-sdk)', () => {
  /**
   * The room's env is built from the daemon's own environment, so a run inside a Claude Code session
   * would otherwise carry that session's CLAUDE_CODE_* variables into every assertion below. The
   * variables are set aside for the test and restored afterwards.
   */
  let setAsideClaudeEnv: Record<string, string> = {};

  beforeEach(() => {
    mockCreateAgentSession.mockReset();
    mockCreateAgentSession.mockResolvedValue({ session: stubAgentSession() });
    mockModelRuntimeCreate.mockReset();
    mockModelRuntimeCreate.mockResolvedValue(makeModelRuntime([BIG_PICKLE]));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    setAsideClaudeEnv = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (key.startsWith('CLAUDE_CODE_') && value !== undefined) {
        setAsideClaudeEnv[key] = value;
        delete process.env[key];
      }
    }
  });

  afterEach(() => {
    Object.assign(process.env, setAsideClaudeEnv);
  });

  it('runs pi --mode rpc --no-session in the container with only the opencode credential', async () => {
    const target = roomTarget();
    const { docker, result, hostSpawn, child, service } = await spawnIntoRoom({ target });

    expect(docker.spawns).toHaveLength(1);
    const args = docker.spawns[0]!.args;
    expect(args.slice(0, 5)).toEqual(['exec', '-i', '-w', '/workspace', '-e']);
    expect(args).toEqual(expect.arrayContaining([CONTAINER, '/usr/local/bin/chatroom-exec']));

    const argvAfterSeparator = args.slice(args.indexOf('--') + 1);
    expect(argvAfterSeparator).toEqual([
      PI_BINARY,
      '--mode',
      'rpc',
      '--no-session',
      '--model',
      'opencode-go/deepseek-v4.1-flash',
      '--thinking',
      'high',
      '--system-prompt',
      'you are a helpful builder',
    ]);

    const envNames = args.filter((arg, index) => args[index - 1] === '-e');
    expect(envNames).toContain('OPENCODE_API_KEY');
    expect(envNames).not.toContain('ANTHROPIC_API_KEY');
    expect(envNames).not.toContain('CLAUDE_CODE_OAUTH_TOKEN');

    const env = docker.spawns[0]!.env ?? {};
    expect(env['OPENCODE_API_KEY']).toBe(ROOM_SECRET);
    expect(Object.keys(env).filter((key) => /^(ANTHROPIC_|CLAUDE_CODE_)/.test(key))).toEqual([]);
    expect(args.join(' ')).not.toContain(ROOM_SECRET);
    expect(args.join(' ')).not.toContain(ANTHROPIC_SECRET);

    expect(result.pid).toBe(child.pid);
    expect(service.getTrackedProcesses().map((p) => p.pid)).toEqual([child.pid]);
    expect(result.harnessSessionId).toBe('pi-room-1');
    expect(hostSpawn).not.toHaveBeenCalled();
    expect(mockCreateAgentSession).not.toHaveBeenCalled();
    expect(mockModelRuntimeCreate).not.toHaveBeenCalled();
  });

  it('passes no --thinking flag when the model carries no thinking variant', async () => {
    const { docker } = await spawnIntoRoom({
      spawnOptions: { model: 'opencode-go/deepseek-v4.1-flash' },
    });

    const args = docker.spawns[0]!.args;
    expect(args.slice(args.indexOf('--') + 1)).toEqual([
      PI_BINARY,
      '--mode',
      'rpc',
      '--no-session',
      '--model',
      'opencode-go/deepseek-v4.1-flash',
      '--system-prompt',
      'you are a helpful builder',
    ]);
  });

  it('refuses a room without the opencode credential before the container is provisioned', async () => {
    const target = roomTarget({ credentials: {} });
    const docker = createFakeDockerCli();
    const service = new PiSdkAgentService({
      execSync: vi.fn(),
      spawn: vi.fn(),
      kill: exitingKill(),
      breakoutTargets: { resolve: async () => target },
      breakoutDocker: docker,
    });

    await expect(service.spawn(piSpawnOptions())).rejects.toMatchObject({
      code: 'BREAKOUT_HARNESS_CREDENTIAL_MISSING',
    });
    expect(target.ensureRunning).not.toHaveBeenCalled();
    expect(docker.calls).toEqual([]);
    expect(docker.spawns).toEqual([]);
  });

  it('refuses a container without the pi binary before the RPC client starts', async () => {
    const docker = createFakeDockerCli({
      respond: (args) =>
        args.includes(`command -v ${PI_BINARY} >/dev/null 2>&1`) ? { exitCode: 1 } : undefined,
    });
    const service = new PiSdkAgentService({
      execSync: vi.fn(),
      spawn: vi.fn(),
      kill: exitingKill(),
      breakoutTargets: { resolve: async () => roomTarget() },
      breakoutDocker: docker,
    });

    await expect(service.spawn(piSpawnOptions())).rejects.toMatchObject({
      code: 'BREAKOUT_HARNESS_UNSUPPORTED',
    });
    expect(docker.spawns).toEqual([]);
  });

  it('keeps today’s host path when the resolver answers null', async () => {
    const resolve = vi.fn(async () => null);
    const docker = createFakeDockerCli();
    const hostKeeper = makeFakeChild(4321);
    const deps = {
      execSync: vi.fn(),
      spawn: vi.fn().mockReturnValue(hostKeeper),
      kill: vi.fn(),
      breakoutTargets: { resolve },
      breakoutDocker: docker,
    };
    const service = new PiSdkAgentService(deps);

    const result = await service.spawn(
      piSpawnOptions({ workingDir: '/tmp/test', model: 'opencode/big-pickle' })
    );

    expect(resolve).toHaveBeenCalledWith('c1', '/tmp/test');
    expect(deps.spawn).toHaveBeenCalledWith(
      process.execPath,
      expect.any(Array),
      expect.any(Object)
    );
    expect(mockCreateAgentSession).toHaveBeenCalled();
    expect(docker.spawns).toEqual([]);
    expect(result.pid).toBe(4321);
  });

  it('refuses a breakout directory that no resolver answers for', async () => {
    const service = new PiSdkAgentService({
      execSync: vi.fn(),
      spawn: vi.fn(),
      kill: vi.fn(),
      breakoutTargets: { resolve: async () => null },
      breakoutDocker: createFakeDockerCli(),
    });

    await expect(
      service.spawn(piSpawnOptions({ workingDir: getBreakoutWorkspaceDir('c1') }))
    ).rejects.toMatchObject({ code: 'BREAKOUT_HARNESS_UNSUPPORTED' });
  });

  it('defers the first turn until resumeTurn, then prompts the same live process', async () => {
    const target = roomTarget();
    const { service, result, sent, docker } = await spawnIntoRoom({
      target,
      spawnOptions: { deferInitialTurn: true },
    });

    expect(sent().filter((record) => record['type'] === 'prompt')).toEqual([]);

    await service.resumeTurn(result.pid, 'resume prompt');
    await vi.waitFor(() =>
      expect(sent().filter((record) => record['type'] === 'prompt')).toHaveLength(1)
    );
    expect(sent().find((record) => record['type'] === 'prompt')).toMatchObject({
      message: 'resume prompt',
    });
    expect(docker.spawns).toHaveLength(1);
    // Only the spawn starts the container; a resume reuses the live process.
    expect(target.ensureRunning).toHaveBeenCalledTimes(1);
  });

  it('stop aborts the RPC, closes stdin and signals the container child', async () => {
    const { service, result, sent, print, child, docker } = await spawnIntoRoom();

    const stopping = service.stop(result.pid);
    await vi.waitFor(() => expect(sent().some((record) => record['type'] === 'abort')).toBe(true));
    const abortRequest = sent().find((record) => record['type'] === 'abort');
    print({ id: abortRequest?.['id'], type: 'response', command: 'abort', success: true });
    await stopping;

    expect(child.stdin.writableEnded).toBe(true);
    const execId = docker.spawns[0]!.args[docker.spawns[0]!.args.indexOf(CONTAINER) + 2]!;
    expect(execId).toMatch(EXEC_UUID);
    expect(docker.calls).toContainEqual({
      args: ['exec', CONTAINER, '/usr/local/bin/chatroom-exec-kill', execId, 'SIGTERM'],
      env: undefined,
    });
  });

  it('surfaces Pi’s stderr as agent log lines, never as protocol', async () => {
    const { result, docker } = await spawnIntoRoom();
    const logLines: string[] = [];
    result.onLogLine?.((line) => logLines.push(line));

    docker.children[0]!.stderr.emit('data', Buffer.from('provider warmup failed\n'));

    await vi.waitFor(() =>
      expect(logLines).toContain('[pi-sdk:builder@c1 stderr] provider warmup failed')
    );
  });

  it('never carries the daemon’s Claude env into the room', async () => {
    process.env['CLAUDE_CODE_MESSAGING_TOKEN'] = 'leak';
    process.env['CLAUDE_CODE_SESSION_ID'] = 'leak';
    process.env['CLAUDE_AGENT_SDK_SOMETHING'] = 'leak';
    try {
      const { docker } = await spawnIntoRoom();

      const args = docker.spawns[0]!.args;
      const envNames = args.filter((arg, index) => args[index - 1] === '-e');
      const claudeName = /^(CLAUDE_CODE_|CLAUDE_AGENT_SDK_)/;
      expect(envNames.filter((name) => claudeName.test(name))).toEqual([]);
      expect(
        Object.keys(docker.spawns[0]!.env ?? {}).filter((key) => claudeName.test(key))
      ).toEqual([]);
      expect(args.join(' ')).not.toContain('leak');
    } finally {
      delete process.env['CLAUDE_CODE_MESSAGING_TOKEN'];
      delete process.env['CLAUDE_CODE_SESSION_ID'];
      delete process.env['CLAUDE_AGENT_SDK_SOMETHING'];
    }
  });

  it('finishes the process once when the room’s docker exec child exits', async () => {
    const { service, result, docker } = await spawnIntoRoom();
    const onExit = vi.fn();
    result.onExit(onExit);

    docker.children[0]!.emit('exit', 0, null);

    expect(onExit).toHaveBeenCalledTimes(1);
    expect(onExit).toHaveBeenCalledWith({ code: 0, signal: null, context: ROOM_SPAWN_CONTEXT });
    expect(service.getTrackedProcesses()).toEqual([]);

    // A stop after the process already finished must not report the exit a second time.
    await service.stop(result.pid);
    expect(onExit).toHaveBeenCalledTimes(1);
  });
});
