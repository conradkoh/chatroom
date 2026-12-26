import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PiSdkAgentService } from './pi-sdk-agent-service.js';
import {
  setActiveAIGatewayAvailability,
  setActiveAIGatewayRouting,
} from '../../../../../ai-gateway/index.js';
import { createSpawnPrompt } from '../../../../../domain/entities/spawn-prompt.js';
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

  afterEach(() => {
    setActiveAIGatewayRouting(undefined);
    setActiveAIGatewayAvailability({ ready: false, enabled: false });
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

  it('listModels hides gateway models while active routing is absent and shows them when active', async () => {
    const gatewayModel = {
      provider: 'chatroom-local-ai-gateway',
      id: 'deepseek-v4.1-flash',
      reasoning: false,
    };
    mockModelRuntimeCreate.mockResolvedValue(
      makeModelRuntime([DEEPSEEK_V41_FLASH, gatewayModel, BIG_PICKLE])
    );
    setActiveAIGatewayRouting(undefined);
    const service = new PiSdkAgentService();
    const direct = [
      'opencode-go/deepseek-v4.1-flash',
      'opencode-go/deepseek-v4.1-flash[thinking=low]',
      'opencode-go/deepseek-v4.1-flash[thinking=high]',
      'opencode-go/deepseek-v4.1-flash[thinking=max]',
      'opencode/big-pickle',
    ];

    await expect(service.listModels()).resolves.toEqual(direct);

    setActiveAIGatewayRouting({ baseUrl: 'http://127.0.0.1:4567', token: 'gateway-token' });
    await expect(service.listModels()).resolves.toEqual([
      'opencode-go/deepseek-v4.1-flash',
      'opencode-go/deepseek-v4.1-flash[thinking=low]',
      'opencode-go/deepseek-v4.1-flash[thinking=high]',
      'opencode-go/deepseek-v4.1-flash[thinking=max]',
      'chatroom-local-ai-gateway/deepseek-v4.1-flash',
      'opencode/big-pickle',
    ]);

    setActiveAIGatewayRouting(undefined);
    await expect(service.listModels()).resolves.toEqual(direct);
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

  it('refuses a saved gateway model before spawning when routing is absent', async () => {
    setActiveAIGatewayRouting(undefined);
    const spawnFn = vi.fn().mockReturnValue(makeFakeChild());
    const service = new PiSdkAgentService({
      execSync: vi.fn(),
      spawn: spawnFn,
      kill: vi.fn(),
    });

    await expect(
      service.spawn({
        workingDir: '/tmp',
        systemPrompt: 'sys',
        prompt: createSpawnPrompt('hello'),
        model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
        context: { machineId: 'm', chatroomId: 'c', role: 'builder' },
        resolvedConvexUrl: 'http://localhost:3210',
      })
    ).rejects.toThrow(
      'AI Gateway is unavailable, so model chatroom-local-ai-gateway/deepseek-v4.1-flash cannot run. Start the AI Gateway in the daemon and try again.'
    );
    expect(spawnFn).not.toHaveBeenCalled();
    expect(mockModelRuntimeCreate).not.toHaveBeenCalled();
    expect(mockCreateAgentSession).not.toHaveBeenCalled();
  });

  it('refuses a saved gateway model with the disabled error when the gateway is ready and disabled', async () => {
    setActiveAIGatewayRouting(undefined);
    setActiveAIGatewayAvailability({ ready: true, enabled: false });
    const spawnFn = vi.fn().mockReturnValue(makeFakeChild());
    const service = new PiSdkAgentService({
      execSync: vi.fn(),
      spawn: spawnFn,
      kill: vi.fn(),
    });

    await expect(
      service.spawn({
        workingDir: '/tmp',
        systemPrompt: 'sys',
        prompt: createSpawnPrompt('hello'),
        model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
        context: { machineId: 'm', chatroomId: 'c', role: 'builder' },
        resolvedConvexUrl: 'http://localhost:3210',
      })
    ).rejects.toThrow(
      'AI Gateway is disabled because no connection is configured. Add a connection in the AI Gateway app to run model chatroom-local-ai-gateway/deepseek-v4.1-flash.'
    );
    expect(spawnFn).not.toHaveBeenCalled();
    expect(mockModelRuntimeCreate).not.toHaveBeenCalled();
    expect(mockCreateAgentSession).not.toHaveBeenCalled();
  });

  it('allows a gateway model to spawn when routing is ready', async () => {
    setActiveAIGatewayRouting({ baseUrl: 'http://127.0.0.1:4567', token: 'gateway-token' });
    mockModelRuntimeCreate.mockResolvedValue(
      makeModelRuntime([
        {
          provider: 'chatroom-local-ai-gateway',
          id: 'deepseek-v4.1-flash',
          reasoning: false,
        },
      ])
    );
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
      model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
      context: { machineId: 'm', chatroomId: 'c', role: 'builder' },
      resolvedConvexUrl: 'http://localhost:3210',
    });

    expect(spawnFn).toHaveBeenCalled();
    expect(mockCreateAgentSession).toHaveBeenCalledWith(
      expect.objectContaining({
        model: expect.objectContaining({
          provider: 'chatroom-local-ai-gateway',
          id: 'deepseek-v4.1-flash',
        }),
      })
    );
  });

  it('refuses a main-room turn with no Pi provider on this machine, naming the remedy', async () => {
    mockModelRuntimeCreate.mockResolvedValue(makeModelRuntime([]));
    const spawnFn = vi.fn().mockReturnValue(makeFakeChild());
    const service = new PiSdkAgentService({
      execSync: vi.fn(),
      spawn: spawnFn,
      kill: vi.fn(),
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

describe('pi-sdk system prompt and delivery observation', () => {
  beforeEach(() => {
    mockCreateAgentSession.mockReset();
    mockCreateAgentSession.mockResolvedValue({ session: stubAgentSession() });
    mockModelRuntimeCreate.mockReset();
    mockModelRuntimeCreate.mockResolvedValue(makeModelRuntime([BIG_PICKLE]));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    setActiveAIGatewayRouting(undefined);
    setActiveAIGatewayAvailability({ ready: false, enabled: false });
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
});
