import { EventEmitter } from 'node:events';

import { describe, expect, it, vi, beforeEach, afterEach, type MockInstance } from 'vitest';

import {
  ClaudeSdkAgentService,
  resetClaudeSdkModuleCacheForTests,
  type ClaudeSdkAgentServiceDeps,
} from './claude-sdk-agent-service.js';
import { TEST_MODEL_CLAUDE } from '../../../../../../testing/test-models.js';
import type { HarnessActivitySignal } from '../../../../../services/agent-process-service/index.js';
import { installBreakoutExecTargets } from '../../../breakout/breakout-exec-target.js';
import { createFakeDockerCli } from '../../../breakout/testing/fake-docker-cli.js';
import { createSpawnPrompt } from '../spawn-prompt.js';

const mockQueryFn = vi.fn();
const mockInterruptFn = vi.fn();

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: (...args: unknown[]) => mockQueryFn(...args),
}));

vi.mock('./claude-sdk-package.js', () => ({
  importBundledClaudeSdk: vi.fn(async () => ({
    query: (...args: unknown[]) => mockQueryFn(...args),
  })),
  getBundledClaudeSdkVersion: vi.fn(() => '0.3.195'),
  resolvePathToClaudeCodeExecutable: vi.fn(async () => '/tmp/claude'),
  formatClaudeSdkLoadError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
}));

function createMockDeps(overrides?: Partial<ClaudeSdkAgentServiceDeps>): ClaudeSdkAgentServiceDeps {
  return {
    execSync: vi.fn(),
    spawn: vi.fn(),
    kill: vi.fn(),
    ...overrides,
  };
}

function makeFakeChild(pid = 4321) {
  const child = new EventEmitter() as EventEmitter & {
    pid: number;
    kill: ReturnType<typeof vi.fn>;
  };
  child.pid = pid;
  child.kill = vi.fn();
  return child;
}

async function* mockSdkMessages(
  messages: Record<string, unknown>[]
): AsyncGenerator<Record<string, unknown>> {
  for (const message of messages) {
    yield message;
  }
}

function stubQuery(messages: Record<string, unknown>[]) {
  const queryInstance = Object.assign(mockSdkMessages(messages), {
    interrupt: mockInterruptFn.mockResolvedValue(undefined),
  });
  mockQueryFn.mockReturnValue(queryInstance);
  return queryInstance;
}

const SPAWN_CONTEXT = { machineId: 'm1', chatroomId: 'c1', role: 'builder' };
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROVIDER_SESSION_ID = 'claude-provider-sess-abc';

describe('ClaudeSdkAgentService', () => {
  let stderrWriteSpy: MockInstance<typeof process.stderr.write>;

  beforeEach(() => {
    resetClaudeSdkModuleCacheForTests();
    stderrWriteSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    mockQueryFn.mockReset();
    mockInterruptFn.mockReset();
  });

  afterEach(() => {
    stderrWriteSpy.mockRestore();
  });

  describe('isInstalled', () => {
    it('returns false when SDK load fails', async () => {
      vi.resetModules();
      vi.doMock('./claude-sdk-package.js', () => ({
        importBundledClaudeSdk: vi.fn(async () => {
          throw new Error('SDK missing');
        }),
        getBundledClaudeSdkVersion: vi.fn(() => '0.3.195'),
        resolvePathToClaudeCodeExecutable: vi.fn(async () => '/tmp/claude'),
        formatClaudeSdkLoadError: (err: unknown) =>
          err instanceof Error ? err.message : String(err),
      }));
      const { ClaudeSdkAgentService: IsolatedService } =
        await import('./claude-sdk-agent-service.js');
      const service = new IsolatedService(createMockDeps());
      expect(await service.isInstalled()).toBe(false);
      vi.resetModules();
    });

    it('returns true when SDK and executable resolve', async () => {
      const service = new ClaudeSdkAgentService(createMockDeps());
      expect(await service.isInstalled()).toBe(true);
    });
  });

  describe('getVersion', () => {
    it('returns pinned SDK semver', async () => {
      const service = new ClaudeSdkAgentService(createMockDeps());
      await expect(service.getVersion()).resolves.toEqual({
        version: '0.3.195',
        major: 0,
      });
    });
  });

  describe('spawn', () => {
    it.each([
      'claude-haiku-5-5',
      'claude-sonnet-5-5',
      'claude-mythos-5-1',
      'claude-mythos-5',
    ] as const)('forwards %s model and effort to SDK query options', async (model) => {
      stubQuery([
        { type: 'system', subtype: 'init', session_id: 'haiku-5-5-session' },
        { type: 'result', subtype: 'success', session_id: 'haiku-5-5-session', is_error: false },
      ]);
      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new ClaudeSdkAgentService(deps);

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'you are helpful',
        model: `anthropic/${model}[effort=xhigh]`,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });

      await vi.waitFor(() => expect(mockQueryFn).toHaveBeenCalledTimes(1));
      expect(mockQueryFn.mock.calls[0]![0]).toMatchObject({
        prompt: 'do work',
        options: expect.objectContaining({
          model,
          effort: 'xhigh',
        }),
      });
      const onAgentEnd = vi.fn();
      result.onAgentEnd?.(onAgentEnd);
      await vi.waitFor(() => expect(onAgentEnd).toHaveBeenCalledTimes(1));
    });

    it('registers keeper PID and fires onOutput/onAgentEnd after mocked stream completes', async () => {
      stubQuery([
        { type: 'system', subtype: 'init', session_id: 'sess-1' },
        {
          type: 'stream_event',
          session_id: 'sess-1',
          event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'hello' } },
        },
        { type: 'result', subtype: 'success', session_id: 'sess-1', is_error: false },
      ]);

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new ClaudeSdkAgentService(deps);

      const onOutput = vi.fn();
      const onAgentEnd = vi.fn();

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'you are helpful',
        model: TEST_MODEL_CLAUDE,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });

      expect(result.pid).toBe(4321);
      expect(result.harnessSessionId).toMatch(UUID_PATTERN);
      expect(result.activityEmitter).toBeDefined();
      expect(deps.spawn).toHaveBeenCalled();

      result.onOutput(onOutput);
      result.onAgentEnd?.(onAgentEnd);

      await vi.waitFor(() => expect(onAgentEnd).toHaveBeenCalledTimes(1));
      expect(onOutput).toHaveBeenCalled();
      expect(mockQueryFn).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: 'do work',
          options: expect.objectContaining({
            systemPrompt: 'you are helpful',
            cwd: '/tmp/work',
            pathToClaudeCodeExecutable: '/tmp/claude',
            maxTurns: 200,
            effort: 'medium',
            permissionMode: 'bypassPermissions',
            allowDangerouslySkipPermissions: true,
            canUseTool: expect.any(Function),
          }),
        })
      );
    });

    it('deferInitialTurn skips query until resumeTurn', async () => {
      stubQuery([
        { type: 'system', subtype: 'init', session_id: 'sess-1' },
        { type: 'result', subtype: 'success', session_id: 'sess-1', is_error: false },
      ]);

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new ClaudeSdkAgentService(deps);

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('bootstrap'),
        systemPrompt: 'you are helpful',
        model: TEST_MODEL_CLAUDE,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
        deferInitialTurn: true,
      });

      expect(result.harnessSessionId).toMatch(UUID_PATTERN);

      await vi.waitFor(() => expect(mockQueryFn).not.toHaveBeenCalled());

      await service.resumeTurn(result.pid, 'injected task');
      await vi.waitFor(() => expect(mockQueryFn).toHaveBeenCalledTimes(1));
      expect(mockQueryFn.mock.calls[0][0]).toMatchObject({
        prompt: 'injected task',
        options: expect.objectContaining({ systemPrompt: 'you are helpful' }),
      });
    });

    it('assigns distinct harnessSessionId per spawn for concurrent deferred sessions', async () => {
      const childA = makeFakeChild(4321);
      const childB = makeFakeChild(4322);
      const deps = createMockDeps({
        spawn: vi.fn().mockReturnValueOnce(childA).mockReturnValueOnce(childB),
      });
      const service = new ClaudeSdkAgentService(deps);

      const [resultA, resultB] = await Promise.all([
        service.spawn({
          workingDir: '/tmp/work-a',
          prompt: createSpawnPrompt('bootstrap a'),
          systemPrompt: 'you are helpful',
          model: TEST_MODEL_CLAUDE,
          context: SPAWN_CONTEXT,
          resolvedConvexUrl: 'http://test:3210',
          deferInitialTurn: true,
        }),
        service.spawn({
          workingDir: '/tmp/work-b',
          prompt: createSpawnPrompt('bootstrap b'),
          systemPrompt: 'you are helpful',
          model: TEST_MODEL_CLAUDE,
          context: SPAWN_CONTEXT,
          resolvedConvexUrl: 'http://test:3210',
          deferInitialTurn: true,
        }),
      ]);

      expect(resultA.harnessSessionId).toMatch(UUID_PATTERN);
      expect(resultB.harnessSessionId).toMatch(UUID_PATTERN);
      expect(resultA.harnessSessionId).not.toBe(resultB.harnessSessionId);
    });
  });

  describe('deferred harness session ID', () => {
    it('keeps provisional harnessSessionId after provider session_id is captured', async () => {
      stubQuery([
        { type: 'system', subtype: 'init', session_id: PROVIDER_SESSION_ID },
        { type: 'result', subtype: 'success', session_id: PROVIDER_SESSION_ID, is_error: false },
      ]);

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new ClaudeSdkAgentService(deps);

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('bootstrap'),
        systemPrompt: 'you are helpful',
        model: TEST_MODEL_CLAUDE,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
        deferInitialTurn: true,
      });

      const provisionalId = result.harnessSessionId;
      expect(provisionalId).toMatch(UUID_PATTERN);

      await service.resumeTurn(result.pid, 'first task');
      await vi.waitFor(() => expect(mockQueryFn).toHaveBeenCalledTimes(1));

      expect(result.harnessSessionId).toBe(provisionalId);
      expect(result.harnessSessionId).not.toBe(PROVIDER_SESSION_ID);
    });

    it('uses provider session_id for in-process resume on subsequent turns', async () => {
      stubQuery([
        { type: 'system', subtype: 'init', session_id: PROVIDER_SESSION_ID },
        { type: 'result', subtype: 'success', session_id: PROVIDER_SESSION_ID, is_error: false },
      ]);

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new ClaudeSdkAgentService(deps);

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('bootstrap'),
        systemPrompt: 'you are helpful',
        model: TEST_MODEL_CLAUDE,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
        deferInitialTurn: true,
      });

      await service.resumeTurn(result.pid, 'first task');
      await vi.waitFor(() => expect(mockQueryFn).toHaveBeenCalledTimes(1));
      expect(mockQueryFn.mock.calls[0][0].options.resume).toBeUndefined();

      stubQuery([
        { type: 'system', subtype: 'init', session_id: PROVIDER_SESSION_ID },
        { type: 'result', subtype: 'success', session_id: PROVIDER_SESSION_ID, is_error: false },
      ]);
      await service.resumeTurn(result.pid, 'second task');
      await vi.waitFor(() => expect(mockQueryFn).toHaveBeenCalledTimes(2));
      expect(mockQueryFn.mock.calls[1][0]).toMatchObject({
        prompt: 'second task',
        options: expect.objectContaining({ resume: PROVIDER_SESSION_ID }),
      });
    });

    it('returns activityEmitter with transport and progress signals from SDK messages', async () => {
      let releaseEvent: (() => void) | undefined;
      const eventGate = new Promise<void>((resolve) => {
        releaseEvent = resolve;
      });

      async function* gatedStream(): AsyncGenerator<Record<string, unknown>> {
        await eventGate;
        yield {
          type: 'stream_event',
          session_id: 'sess-1',
          event: {
            type: 'content_block_delta',
            delta: { type: 'text_delta', text: 'typed hello' },
          },
        };
        await new Promise(() => {});
      }

      const queryInstance = Object.assign(gatedStream(), {
        interrupt: mockInterruptFn.mockResolvedValue(undefined),
      });
      mockQueryFn.mockReturnValue(queryInstance);

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new ClaudeSdkAgentService(deps);

      const spawnPromise = service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'you are helpful',
        model: TEST_MODEL_CLAUDE,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });
      const result = await spawnPromise;

      expect(result.activityEmitter).toBeDefined();
      const signals: HarnessActivitySignal[] = [];
      result.activityEmitter!.onActivity((signal) => signals.push(signal));

      releaseEvent!();
      await vi.waitFor(() =>
        expect(signals.some((s) => s.source === 'claude-sdk.stream.text-delta')).toBe(true)
      );

      expect(signals.some((s) => s.kind === 'transport')).toBe(true);
      expect(signals.some((s) => s.kind === 'progress')).toBe(true);
    });

    it('native multi-turn invariant: two resumeTurns each emit onAgentEnd', async () => {
      stubQuery([
        { type: 'system', subtype: 'init', session_id: PROVIDER_SESSION_ID },
        {
          type: 'assistant',
          message: { role: 'assistant', content: [{ type: 'text', text: 'turn one\n' }] },
        },
        { type: 'result', subtype: 'success', session_id: PROVIDER_SESSION_ID, is_error: false },
      ]);

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new ClaudeSdkAgentService(deps);

      const onEnd = vi.fn();
      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('bootstrap'),
        systemPrompt: 'you are helpful',
        model: TEST_MODEL_CLAUDE,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
        deferInitialTurn: true,
      });
      if (!result.onAgentEnd) throw new Error('expected onAgentEnd');
      result.onAgentEnd(onEnd);

      const originalEmitter = result.activityEmitter;
      const progressFirstFlags: boolean[] = [];
      result.activityEmitter?.onActivity((signal) => {
        if (signal.kind === 'progress') progressFirstFlags.push(signal.isFirstForTurn);
      });

      await service.resumeTurn(result.pid, 'first task');
      await vi.waitFor(() => expect(onEnd).toHaveBeenCalledTimes(1));
      expect(originalEmitter).toBe(result.activityEmitter);
      expect(progressFirstFlags[0]).toBe(true);

      stubQuery([
        { type: 'system', subtype: 'init', session_id: PROVIDER_SESSION_ID },
        {
          type: 'assistant',
          message: { role: 'assistant', content: [{ type: 'text', text: 'turn two\n' }] },
        },
        { type: 'result', subtype: 'success', session_id: PROVIDER_SESSION_ID, is_error: false },
      ]);
      progressFirstFlags.length = 0;
      await service.resumeTurn(result.pid, 'second task');
      await vi.waitFor(() => expect(onEnd).toHaveBeenCalledTimes(2));
      expect(progressFirstFlags[0]).toBe(true);
    });

    it('fires onHarnessSessionIdUpdated when provider session_id is first captured', async () => {
      stubQuery([
        { type: 'system', subtype: 'init', session_id: PROVIDER_SESSION_ID },
        { type: 'result', subtype: 'success', session_id: PROVIDER_SESSION_ID, is_error: false },
      ]);

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new ClaudeSdkAgentService(deps);

      const onSessionIdUpdated = vi.fn();
      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('bootstrap'),
        systemPrompt: 'you are helpful',
        model: TEST_MODEL_CLAUDE,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
        deferInitialTurn: true,
      });
      result.onHarnessSessionIdUpdated?.(onSessionIdUpdated);

      await service.resumeTurn(result.pid, 'first task');
      await vi.waitFor(() => expect(onSessionIdUpdated).toHaveBeenCalledTimes(1));
      expect(onSessionIdUpdated).toHaveBeenCalledWith({
        correlationId: result.harnessSessionId,
        resumableId: PROVIDER_SESSION_ID,
        source: 'provider_allocated',
      });
    });

    it('canUseTool auto-allows headless tool execution', async () => {
      stubQuery([
        { type: 'result', subtype: 'success', session_id: PROVIDER_SESSION_ID, is_error: false },
      ]);

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new ClaudeSdkAgentService(deps);

      await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'you are helpful',
        model: TEST_MODEL_CLAUDE,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });

      await vi.waitFor(() => expect(mockQueryFn).toHaveBeenCalled());
      const canUseTool = mockQueryFn.mock.calls[0][0].options.canUseTool as (
        toolName: string,
        input: Record<string, unknown>
      ) => Promise<{ behavior: string; updatedInput: Record<string, unknown> }>;
      const input = { command: 'ls' };
      await expect(canUseTool('bash', input)).resolves.toEqual({
        behavior: 'allow',
        updatedInput: input,
      });
    });
  });

  describe('system prompt and delivery observation', () => {
    beforeEach(() => {
      resetClaudeSdkModuleCacheForTests();
      mockQueryFn.mockReset();
      mockInterruptFn.mockReset();
    });

    it('observes the supplied system prompt once and the accepted query once', async () => {
      stubQuery([
        { type: 'system', subtype: 'init', session_id: 'sess-1' },
        {
          type: 'stream_event',
          session_id: 'sess-1',
          event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'hi' } },
        },
        { type: 'result', subtype: 'success', session_id: 'sess-1', is_error: false },
      ]);

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new ClaudeSdkAgentService(deps);
      const onSystemPromptObserved = vi.fn();
      const onDeliveryObserved = vi.fn();

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('bootstrap'),
        systemPrompt: 'SYS-BYTES',
        model: TEST_MODEL_CLAUDE,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
        deferInitialTurn: true,
        onSystemPromptObserved,
      });

      expect(onSystemPromptObserved).not.toHaveBeenCalled();

      await service.resumeTurn(result.pid, 'TASK-BYTES', onDeliveryObserved);
      await vi.waitFor(() => expect(onDeliveryObserved).toHaveBeenCalledTimes(1));

      expect(onSystemPromptObserved).toHaveBeenCalledTimes(1);
      expect(onSystemPromptObserved).toHaveBeenCalledWith({
        observedAt: expect.any(Number),
        body: { kind: 'dedicated_system', text: 'SYS-BYTES' },
      });
      expect(onDeliveryObserved).toHaveBeenCalledWith({
        text: 'TASK-BYTES',
        observedAt: expect.any(Number),
      });
      expect(onDeliveryObserved.mock.calls[0]![0].text).toBe(mockQueryFn.mock.calls[0]![0].prompt);
      expect(onSystemPromptObserved.mock.invocationCallOrder[0]).toBeLessThan(
        onDeliveryObserved.mock.invocationCallOrder[0]!
      );

      await service.stop(result.pid);
    });

    it('never observes from speculative iterator construction', async () => {
      let release: (() => void) | undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      async function* gatedStream(): AsyncGenerator<Record<string, unknown>> {
        await gate;
        yield { type: 'system', subtype: 'init', session_id: 'sess-1' };
        yield { type: 'result', subtype: 'success', session_id: 'sess-1', is_error: false };
      }
      mockQueryFn.mockReturnValue(
        Object.assign(gatedStream(), { interrupt: mockInterruptFn.mockResolvedValue(undefined) })
      );

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new ClaudeSdkAgentService(deps);
      const onSystemPromptObserved = vi.fn();
      const onDeliveryObserved = vi.fn();

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('bootstrap'),
        systemPrompt: 'SYS-BYTES',
        model: TEST_MODEL_CLAUDE,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
        deferInitialTurn: true,
        onSystemPromptObserved,
      });

      await service.resumeTurn(result.pid, 'TASK-BYTES', onDeliveryObserved);
      await vi.waitFor(() => expect(mockQueryFn).toHaveBeenCalledTimes(1));
      expect(onSystemPromptObserved).not.toHaveBeenCalled();
      expect(onDeliveryObserved).not.toHaveBeenCalled();

      release!();
      await vi.waitFor(() => expect(onDeliveryObserved).toHaveBeenCalledTimes(1));
      expect(onSystemPromptObserved).toHaveBeenCalledTimes(1);

      await service.stop(result.pid);
    });

    it('reports a second delivery and no second system observation on the next turn', async () => {
      stubQuery([
        { type: 'system', subtype: 'init', session_id: 'sess-1' },
        { type: 'result', subtype: 'success', session_id: 'sess-1', is_error: false },
      ]);

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new ClaudeSdkAgentService(deps);
      const onSystemPromptObserved = vi.fn();
      const onDeliveryObserved = vi.fn();

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('bootstrap'),
        systemPrompt: 'SYS-BYTES',
        model: TEST_MODEL_CLAUDE,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
        deferInitialTurn: true,
        onSystemPromptObserved,
      });

      await service.resumeTurn(result.pid, 'first task', onDeliveryObserved);
      await vi.waitFor(() => expect(onDeliveryObserved).toHaveBeenCalledTimes(1));

      stubQuery([
        { type: 'system', subtype: 'init', session_id: 'sess-1' },
        { type: 'result', subtype: 'success', session_id: 'sess-1', is_error: false },
      ]);
      await service.resumeTurn(result.pid, 'second task', onDeliveryObserved);
      await vi.waitFor(() => expect(onDeliveryObserved).toHaveBeenCalledTimes(2));

      expect(onSystemPromptObserved).toHaveBeenCalledTimes(1);
      expect(onDeliveryObserved.mock.calls[1]![0].text).toBe('second task');

      await service.stop(result.pid);
    });

    it('reports nothing when the query throws before yielding a message', async () => {
      mockQueryFn.mockReturnValue(
        Object.assign(
          (async function* () {
            throw new Error('provider rejected');
          })(),
          { interrupt: mockInterruptFn.mockResolvedValue(undefined) }
        )
      );

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new ClaudeSdkAgentService(deps);
      const onSystemPromptObserved = vi.fn();
      const onDeliveryObserved = vi.fn();

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('bootstrap'),
        systemPrompt: 'SYS-BYTES',
        model: TEST_MODEL_CLAUDE,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
        deferInitialTurn: true,
        onSystemPromptObserved,
      });
      const onExit = vi.fn();
      result.onExit(onExit);

      await service.resumeTurn(result.pid, 'TASK-BYTES', onDeliveryObserved);

      await vi.waitFor(() =>
        expect(onExit).toHaveBeenCalledWith(expect.objectContaining({ code: 1 }))
      );
      expect(onSystemPromptObserved).not.toHaveBeenCalled();
      expect(onDeliveryObserved).not.toHaveBeenCalled();
    });
  });

  describe('stop', () => {
    it('cleans up session and kills keeper', async () => {
      stubQuery([{ type: 'result', subtype: 'success', session_id: 'sess-1', is_error: false }]);

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new ClaudeSdkAgentService(deps);

      const onAgentEnd = vi.fn();
      const onExit = vi.fn();

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'you are helpful',
        model: TEST_MODEL_CLAUDE,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });

      await vi.waitFor(() => expect(mockQueryFn).toHaveBeenCalled());
      result.onAgentEnd?.(onAgentEnd);
      result.onExit(onExit);
      await vi.waitFor(() => expect(onAgentEnd).toHaveBeenCalledTimes(1));

      await service.stop(result.pid);

      await vi.waitFor(() => expect(onExit).toHaveBeenCalledTimes(1));
      expect(child.kill).toHaveBeenCalled();
    }, 10_000);
  });
});

describe('ClaudeSdkAgentService breakout room targets', () => {
  const ROOM_WORKSPACE = '/home/u/.chatroom/breakout/rooms/c1/workspace';

  function roomTarget(overrides: Record<string, unknown> = {}) {
    return {
      chatroomId: 'c1',
      containerName: 'chatroom-breakout-c1',
      hostWorkspaceDir: ROOM_WORKSPACE,
      ensureRunning: vi.fn(async () => undefined),
      credentials: {
        anthropic: { kind: 'oauth_token' as const, secret: 'sk-ant-oat-x', updatedAt: 0 },
      },
      breakoutSessionId: 'session-1',
      containerConvexUrl: null,
      gatewayUrl: 'http://host.docker.internal:41000',
      opencodeHostPort: async () => 54321,
      ...overrides,
    };
  }

  function spawnInput(workingDir: string) {
    return {
      workingDir,
      prompt: createSpawnPrompt('do work'),
      systemPrompt: 'you are helpful',
      model: TEST_MODEL_CLAUDE,
      context: SPAWN_CONTEXT,
      resolvedConvexUrl: 'http://test:3210',
    };
  }

  beforeEach(() => {
    resetClaudeSdkModuleCacheForTests();
    mockQueryFn.mockReset();
    mockInterruptFn.mockReset();
  });

  it('installs no container spawn hook for a host room', async () => {
    stubQuery([{ type: 'result', subtype: 'success', session_id: 'sess-1', is_error: false }]);
    const resolve = vi.fn(async () => null);
    const service = new ClaudeSdkAgentService(
      createMockDeps({
        spawn: vi.fn().mockReturnValue(makeFakeChild()),
        breakoutTargets: { resolve },
      })
    );

    await service.spawn(spawnInput('/tmp/work'));

    await vi.waitFor(() => expect(mockQueryFn).toHaveBeenCalledTimes(1));
    expect(resolve).toHaveBeenCalledWith('c1', '/tmp/work');
    expect(mockQueryFn.mock.calls[0]![0].options).not.toHaveProperty('spawnClaudeCodeProcess');
  });

  it('consults the installed resolver when none was injected', async () => {
    stubQuery([{ type: 'result', subtype: 'success', session_id: 'sess-1', is_error: false }]);
    const target = roomTarget();
    const service = new ClaudeSdkAgentService(
      createMockDeps({ spawn: vi.fn().mockReturnValue(makeFakeChild()) })
    );
    installBreakoutExecTargets({ resolve: async () => target });

    try {
      await service.spawn(spawnInput(ROOM_WORKSPACE));
    } finally {
      installBreakoutExecTargets(null);
    }

    await vi.waitFor(() => expect(mockQueryFn).toHaveBeenCalledTimes(1));
    expect(target.ensureRunning).toHaveBeenCalledTimes(1);
  });

  it('runs the turn through docker exec after ensuring the room container is running', async () => {
    stubQuery([{ type: 'result', subtype: 'success', session_id: 'sess-1', is_error: false }]);
    const target = roomTarget();
    const docker = createFakeDockerCli({ binaryPath: null });
    const service = new ClaudeSdkAgentService(
      createMockDeps({
        spawn: vi.fn().mockReturnValue(makeFakeChild()),
        breakoutTargets: { resolve: async () => target },
        breakoutDocker: docker,
      })
    );

    await service.spawn(spawnInput(ROOM_WORKSPACE));

    await vi.waitFor(() => expect(mockQueryFn).toHaveBeenCalledTimes(1));
    expect(target.ensureRunning).toHaveBeenCalledTimes(1);
    const options = mockQueryFn.mock.calls[0]![0].options;
    expect(typeof options.spawnClaudeCodeProcess).toBe('function');

    options.spawnClaudeCodeProcess({
      command: '/tmp/claude',
      args: [],
      cwd: ROOM_WORKSPACE,
      env: {},
      signal: new AbortController().signal,
    });
    expect(docker.spawns).toHaveLength(1);
    expect(docker.spawns[0]!.args).toContain('chatroom-breakout-c1');
  });

  it('fails the turn without querying when the room container cannot be ensured', async () => {
    const target = roomTarget({
      ensureRunning: vi.fn(async () => {
        throw new Error('docker unavailable');
      }),
    });
    const service = new ClaudeSdkAgentService(
      createMockDeps({
        spawn: vi.fn().mockReturnValue(makeFakeChild()),
        breakoutTargets: { resolve: async () => target },
        breakoutDocker: createFakeDockerCli({ binaryPath: null }),
      })
    );
    const onTurnResult = vi.fn();

    const result = await service.spawn(spawnInput(ROOM_WORKSPACE));
    result.onTurnResult?.(onTurnResult);

    await vi.waitFor(() =>
      expect(onTurnResult).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed' }))
    );
    expect(target.ensureRunning).toHaveBeenCalledTimes(1);
    expect(mockQueryFn).not.toHaveBeenCalled();
  });

  it('refuses before provisioning when the room has no anthropic credential', async () => {
    const target = roomTarget({ credentials: {} });
    const docker = createFakeDockerCli({ binaryPath: null });
    const service = new ClaudeSdkAgentService(
      createMockDeps({
        spawn: vi.fn().mockReturnValue(makeFakeChild()),
        breakoutTargets: { resolve: async () => target },
        breakoutDocker: docker,
      })
    );

    await expect(service.spawn(spawnInput(ROOM_WORKSPACE))).rejects.toMatchObject({
      code: 'BREAKOUT_HARNESS_CREDENTIAL_MISSING',
    });
    expect(target.ensureRunning).not.toHaveBeenCalled();
    expect(docker.calls).toEqual([]); // the container was never touched
    expect(mockQueryFn).not.toHaveBeenCalled();
  });

  it('restores the host spawn path once the installed breakout resolver is cleared', async () => {
    stubQuery([{ type: 'result', subtype: 'success', session_id: 'sess-1', is_error: false }]);
    const target = roomTarget();
    const service = new ClaudeSdkAgentService(
      createMockDeps({
        spawn: vi.fn().mockReturnValue(makeFakeChild()),
        breakoutDocker: createFakeDockerCli({ binaryPath: null }),
      })
    );

    installBreakoutExecTargets({ resolve: async () => target });
    installBreakoutExecTargets(null);
    await service.spawn(spawnInput(ROOM_WORKSPACE));

    await vi.waitFor(() => expect(mockQueryFn).toHaveBeenCalledTimes(1));
    expect(target.ensureRunning).not.toHaveBeenCalled();
    expect(mockQueryFn.mock.calls[0]![0].options).not.toHaveProperty('spawnClaudeCodeProcess');
  });
});
