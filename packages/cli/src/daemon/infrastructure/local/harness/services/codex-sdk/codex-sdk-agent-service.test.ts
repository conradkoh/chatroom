import { EventEmitter } from 'node:events';

import { CODEX_REASONING_LEVEL_VALUES } from '@workspace/backend/src/domain/entities/harness/codex-sdk.model-variants.js';
import { describe, expect, it, vi, beforeEach, afterEach, type MockInstance } from 'vitest';

import {
  CodexSdkAgentService,
  resetCodexSdkModuleCacheForTests,
  type CodexSdkAgentServiceDeps,
} from './codex-sdk-agent-service.js';
import type { CodexCatalogExecError, CodexCatalogExecFile } from './codex-sdk-model-catalog.js';
import { TEST_MODEL_CODEX } from '../../../../../../testing/test-models.js';
import { createSpawnPrompt } from '../../../../../domain/entities/spawn-prompt.js';
import type { HarnessActivitySignal } from '../../../../../services/agent-process-service/index.js';

const mockStartThread = vi.fn();
const mockResumeThread = vi.fn();
const mockRunStreamed = vi.fn();
const mockCodex = vi.fn();

vi.mock('@openai/codex-sdk', () => ({
  Codex: mockCodex,
}));

vi.mock('./codex-sdk-package.js', () => ({
  importBundledCodexSdk: vi.fn(async () => ({
    Codex: mockCodex,
  })),
  getBundledCodexSdkVersion: vi.fn(() => '0.159.2'),
  resolveCodexExecutablePath: vi.fn(() => '/tmp/codex'),
  formatCodexSdkError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
  formatCodexSdkLoadError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
}));

function createMockDeps(overrides?: Partial<CodexSdkAgentServiceDeps>): CodexSdkAgentServiceDeps {
  return {
    execSync: vi.fn(),
    spawn: vi.fn(),
    kill: vi.fn(),
    execFile: vi.fn(),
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

function makeThread(overrides?: Record<string, unknown>) {
  return {
    id: null,
    runStreamed: mockRunStreamed,
    ...overrides,
  };
}

function stubStream(events: Record<string, unknown>[], overrides?: Record<string, unknown>) {
  const thread = makeThread(overrides);
  mockStartThread.mockReturnValue(thread);
  mockResumeThread.mockReturnValue(thread);
  mockRunStreamed.mockResolvedValue({
    events: (async function* () {
      for (const event of events) {
        yield event;
      }
    })(),
  });
  return thread;
}

const SPAWN_CONTEXT = { machineId: 'm1', chatroomId: 'c1', role: 'builder' };
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const THREAD_ID = 'codex-thread-abc';

function completedTurnEvents(): Record<string, unknown>[] {
  return [
    { type: 'thread.started', thread_id: THREAD_ID },
    {
      type: 'item.completed',
      item: { id: 'i1', type: 'agent_message', text: 'hello' },
    },
    {
      type: 'turn.completed',
      usage: {
        input_tokens: 10,
        cached_input_tokens: 0,
        cache_write_input_tokens: 0,
        output_tokens: 5,
        reasoning_output_tokens: 2,
      },
    },
  ];
}

describe('CodexSdkAgentService', () => {
  let stderrWriteSpy: MockInstance<typeof process.stderr.write>;

  beforeEach(() => {
    resetCodexSdkModuleCacheForTests();
    stderrWriteSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    mockCodex.mockReset();
    mockCodex.mockImplementation(
      class {
        startThread = mockStartThread;
        resumeThread = mockResumeThread;
      } as never
    );
    mockStartThread.mockClear();
    mockResumeThread.mockClear();
    mockRunStreamed.mockClear();
  });

  afterEach(() => {
    stderrWriteSpy.mockRestore();
  });

  describe('isInstalled', () => {
    it('returns false when SDK load fails', async () => {
      vi.resetModules();
      vi.doMock('./codex-sdk-package.js', () => ({
        importBundledCodexSdk: vi.fn(async () => {
          throw new Error('SDK missing');
        }),
        getBundledCodexSdkVersion: vi.fn(() => '0.159.2'),
        formatCodexSdkError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
        formatCodexSdkLoadError: (err: unknown) =>
          err instanceof Error ? err.message : String(err),
      }));
      const { CodexSdkAgentService: IsolatedService } =
        await import('./codex-sdk-agent-service.js');
      const service = new IsolatedService(createMockDeps());
      expect(await service.isInstalled()).toBe(false);
      vi.resetModules();
    });

    it('returns true when SDK loads', async () => {
      const service = new CodexSdkAgentService(createMockDeps());
      expect(await service.isInstalled()).toBe(true);
    });
  });

  describe('getVersion', () => {
    it('returns pinned SDK semver', async () => {
      const service = new CodexSdkAgentService(createMockDeps());
      await expect(service.getVersion()).resolves.toEqual({
        version: '0.159.2',
        major: 0,
      });
    });
  });

  describe('listModels', () => {
    it('returns the canonical model strings the machine’s Codex catalog reports', async () => {
      const calls: { file: string; args: readonly string[]; options: Record<string, unknown> }[] =
        [];
      const execFile: CodexCatalogExecFile = (file, args, options, callback) => {
        calls.push({ file, args, options });
        callback(
          null,
          JSON.stringify({
            models: [
              {
                slug: 'gpt-6.2-sol',
                visibility: 'list',
                supported_reasoning_levels: [{ effort: 'high' }],
              },
            ],
          }),
          ''
        );
      };
      const service = new CodexSdkAgentService(createMockDeps({ execFile }));

      await expect(service.listModels()).resolves.toEqual([
        'openai/gpt-6.2-sol',
        'openai/gpt-6.2-sol[reasoning=none]',
        'openai/gpt-6.2-sol[reasoning=high]',
      ]);
      // The SDK's own resolved executable runs the catalog command.
      expect(calls).toHaveLength(1);
      expect(calls[0]?.file).toBe('/tmp/codex');
      expect(calls[0]?.args).toEqual(['debug', 'models']);
    });

    it('rejects when the local Codex catalog cannot be read', async () => {
      const execFile: CodexCatalogExecFile = (_file, _args, _options, callback) => {
        callback(
          Object.assign(new Error('spawn /tmp/codex ENOENT'), {
            code: 'ENOENT',
          }) as CodexCatalogExecError,
          '',
          ''
        );
      };
      const service = new CodexSdkAgentService(createMockDeps({ execFile }));
      await expect(service.listModels()).rejects.toThrow(/Codex model catalog command failed/);
    });
  });

  describe('spawn', () => {
    it('starts a thread with working directory and streams a turn to onAgentEnd', async () => {
      stubStream(completedTurnEvents());

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CodexSdkAgentService(deps);

      const onOutput = vi.fn();
      const onAgentEnd = vi.fn();

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'you are helpful',
        model: TEST_MODEL_CODEX,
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

      expect(mockStartThread).toHaveBeenCalledWith({
        workingDirectory: '/tmp/work',
        skipGitRepoCheck: true,
        sandboxMode: 'danger-full-access',
        networkAccessEnabled: true,
        model: TEST_MODEL_CODEX,
      });
      expect(mockCodex).toHaveBeenCalledWith(
        expect.objectContaining({
          env: expect.objectContaining({ CHATROOM_CONVEX_URL: 'http://test:3210' }),
        })
      );
      expect(mockRunStreamed).toHaveBeenCalledWith(
        expect.stringContaining('you are helpful'),
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      );
    });

    it('passes a model through to thread options when provided', async () => {
      stubStream(completedTurnEvents());

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CodexSdkAgentService(deps);

      await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'you are helpful',
        model: 'gpt-5.6',
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });

      await vi.waitFor(() => expect(mockStartThread).toHaveBeenCalled());
      expect(mockStartThread).toHaveBeenCalledWith({
        workingDirectory: '/tmp/work',
        skipGitRepoCheck: true,
        sandboxMode: 'danger-full-access',
        networkAccessEnabled: true,
        model: 'gpt-5.6',
      });
    });

    it('deferInitialTurn skips runStreamed until resumeTurn', async () => {
      stubStream(completedTurnEvents());

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CodexSdkAgentService(deps);

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('bootstrap'),
        systemPrompt: 'you are helpful',
        model: TEST_MODEL_CODEX,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
        deferInitialTurn: true,
      });

      await vi.waitFor(() => expect(mockRunStreamed).not.toHaveBeenCalled());

      await service.resumeTurn(result.pid, 'injected task');
      await vi.waitFor(() => expect(mockRunStreamed).toHaveBeenCalledTimes(1));
      expect(mockRunStreamed.mock.calls[0][0]).toContain('injected task');
      expect(mockRunStreamed.mock.calls[0][0]).toContain('you are helpful');
    });

    it('returns activityEmitter with transport and progress signals from stream events', async () => {
      let releaseEvent: (() => void) | undefined;
      const eventGate = new Promise<void>((resolve) => {
        releaseEvent = resolve;
      });

      async function* gatedStream(): AsyncGenerator<Record<string, unknown>> {
        await eventGate;
        yield { type: 'thread.started', thread_id: THREAD_ID };
        yield {
          type: 'item.completed',
          item: { id: 'i1', type: 'agent_message', text: 'typed hello' },
        };
        yield {
          type: 'turn.completed',
          usage: {
            input_tokens: 1,
            cached_input_tokens: 0,
            cache_write_input_tokens: 0,
            output_tokens: 1,
            reasoning_output_tokens: 0,
          },
        };
      }

      const thread = makeThread();
      mockStartThread.mockReturnValue(thread);
      mockRunStreamed.mockResolvedValue({ events: gatedStream() });

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CodexSdkAgentService(deps);

      const onOutput = vi.fn();
      const onAgentEnd = vi.fn();
      const spawnPromise = service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'you are helpful',
        model: TEST_MODEL_CODEX,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });
      const result = await spawnPromise;

      expect(result.activityEmitter).toBeDefined();
      const signals: HarnessActivitySignal[] = [];
      result.activityEmitter!.onActivity((signal) => signals.push(signal));
      result.onOutput(onOutput);
      result.onAgentEnd?.(onAgentEnd);

      releaseEvent!();
      await vi.waitFor(() =>
        expect(signals.some((s) => s.source === 'codex-sdk.item.agent-message')).toBe(true)
      );

      expect(signals.some((s) => s.kind === 'transport')).toBe(true);
      expect(signals.some((s) => s.kind === 'progress')).toBe(true);
      expect(onOutput).toHaveBeenCalled();
      await vi.waitFor(() => expect(onAgentEnd).toHaveBeenCalledTimes(1));
    });

    it('native multi-turn invariant: two resumeTurns each emit onAgentEnd', async () => {
      stubStream(completedTurnEvents());

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CodexSdkAgentService(deps);

      const onEnd = vi.fn();
      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('bootstrap'),
        systemPrompt: 'you are helpful',
        model: TEST_MODEL_CODEX,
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

      stubStream(completedTurnEvents());
      progressFirstFlags.length = 0;
      await service.resumeTurn(result.pid, 'second task');
      await vi.waitFor(() => expect(onEnd).toHaveBeenCalledTimes(2));
      expect(progressFirstFlags[0]).toBe(true);
      expect(mockRunStreamed).toHaveBeenCalledTimes(2);
    });

    it('fires onHarnessSessionIdUpdated when thread.started reports the thread id', async () => {
      stubStream(completedTurnEvents());

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CodexSdkAgentService(deps);

      const onSessionIdUpdated = vi.fn();
      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'you are helpful',
        model: TEST_MODEL_CODEX,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });
      result.onHarnessSessionIdUpdated?.(onSessionIdUpdated);

      await vi.waitFor(() => expect(onSessionIdUpdated).toHaveBeenCalledTimes(1));
      expect(onSessionIdUpdated).toHaveBeenCalledWith({
        correlationId: result.harnessSessionId,
        resumableId: THREAD_ID,
        source: 'provider_allocated',
      });
    });
  });

  describe('model variants', () => {
    it('decodes a reasoning variant into model + SDK reasoning option', async () => {
      stubStream(completedTurnEvents());

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CodexSdkAgentService(deps);

      await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'you are helpful',
        model: 'gpt-5.6-sol[reasoning=high]',
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });

      await vi.waitFor(() => expect(mockStartThread).toHaveBeenCalled());
      expect(mockStartThread).toHaveBeenCalledWith({
        workingDirectory: '/tmp/work',
        skipGitRepoCheck: true,
        sandboxMode: 'danger-full-access',
        networkAccessEnabled: true,
        model: 'gpt-5.6-sol',
        modelReasoningEffort: 'high',
      });
    });

    it('decodes reasoning=max variant into model + SDK reasoning option', async () => {
      stubStream(completedTurnEvents());

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CodexSdkAgentService(deps);

      await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'you are helpful',
        model: 'gpt-5.6-sol[reasoning=max]',
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });

      await vi.waitFor(() => expect(mockStartThread).toHaveBeenCalled());
      expect(mockStartThread).toHaveBeenCalledWith({
        workingDirectory: '/tmp/work',
        skipGitRepoCheck: true,
        sandboxMode: 'danger-full-access',
        networkAccessEnabled: true,
        model: 'gpt-5.6-sol',
        modelReasoningEffort: 'max',
      });
    });

    it('omits the SDK reasoning option for reasoning=none', async () => {
      stubStream(completedTurnEvents());

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CodexSdkAgentService(deps);

      await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'you are helpful',
        model: 'gpt-5.6-sol[reasoning=none]',
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });

      await vi.waitFor(() => expect(mockStartThread).toHaveBeenCalled());
      expect(mockStartThread).toHaveBeenCalledWith({
        workingDirectory: '/tmp/work',
        skipGitRepoCheck: true,
        sandboxMode: 'danger-full-access',
        networkAccessEnabled: true,
        model: 'gpt-5.6-sol',
      });
    });

    it('refuses to start on a malformed variant', async () => {
      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CodexSdkAgentService(deps);

      await expect(
        service.spawn({
          workingDir: '/tmp/work',
          prompt: createSpawnPrompt('do work'),
          systemPrompt: 'you are helpful',
          model: 'gpt-5.6-sol[reasoning',
          context: SPAWN_CONTEXT,
          resolvedConvexUrl: 'http://test:3210',
        })
      ).rejects.toThrow('malformed model variant');
      // Refusal happens before any side effects (no keeper process spawned).
      expect(deps.spawn).not.toHaveBeenCalled();
    });

    it('refuses to start on an unknown variant param', async () => {
      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CodexSdkAgentService(deps);

      await expect(
        service.spawn({
          workingDir: '/tmp/work',
          prompt: createSpawnPrompt('do work'),
          systemPrompt: 'you are helpful',
          model: 'gpt-5.6-sol[thinking=high]',
          context: SPAWN_CONTEXT,
          resolvedConvexUrl: 'http://test:3210',
        })
      ).rejects.toThrow('unsupported variant params');
      expect(deps.spawn).not.toHaveBeenCalled();
    });

    it('refuses to start on a disallowed reasoning value', async () => {
      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CodexSdkAgentService(deps);

      await expect(
        service.spawn({
          workingDir: '/tmp/work',
          prompt: createSpawnPrompt('do work'),
          systemPrompt: 'you are helpful',
          model: 'gpt-5.6-sol[reasoning=turbo]',
          context: SPAWN_CONTEXT,
          resolvedConvexUrl: 'http://test:3210',
        })
      ).rejects.toThrow('unsupported variant params');
      expect(deps.spawn).not.toHaveBeenCalled();
    });

    it.each(CODEX_REASONING_LEVEL_VALUES)(
      'forwards reasoning=%s as the matching SDK effort',
      async (level) => {
        stubStream(completedTurnEvents());
        const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(makeFakeChild()) });
        const service = new CodexSdkAgentService(deps);

        await service.spawn({
          workingDir: '/tmp/work',
          prompt: createSpawnPrompt('do work'),
          systemPrompt: 'you are helpful',
          model: `gpt-6.2-sol[reasoning=${level}]`,
          context: SPAWN_CONTEXT,
          resolvedConvexUrl: 'http://test:3210',
        });

        await vi.waitFor(() => expect(mockStartThread).toHaveBeenCalled());
        const options = mockStartThread.mock.calls[0][0];
        expect(options.model).toBe('gpt-6.2-sol');
        if (level === 'none') {
          expect(options).not.toHaveProperty('modelReasoningEffort');
        } else {
          expect(options.modelReasoningEffort).toBe(level);
        }
      }
    );

    it('omits the SDK reasoning option for a plain model id', async () => {
      stubStream(completedTurnEvents());
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(makeFakeChild()) });
      const service = new CodexSdkAgentService(deps);

      await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'you are helpful',
        model: 'gpt-6.2-sol',
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });

      await vi.waitFor(() => expect(mockStartThread).toHaveBeenCalled());
      const options = mockStartThread.mock.calls[0][0];
      expect(options.model).toBe('gpt-6.2-sol');
      expect(options).not.toHaveProperty('modelReasoningEffort');
    });
  });

  describe('system prompt and delivery observation', () => {
    it('observes the inline segment once and the exact accepted runStreamed prompt', async () => {
      stubStream(completedTurnEvents());

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CodexSdkAgentService(deps);
      const onSystemPromptObserved = vi.fn();
      const onDeliveryObserved = vi.fn();

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('bootstrap'),
        systemPrompt: 'SYS-BYTES',
        model: TEST_MODEL_CODEX,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
        deferInitialTurn: true,
        onSystemPromptObserved,
      });

      await service.resumeTurn(result.pid, 'TASK-BYTES', onDeliveryObserved);
      await vi.waitFor(() => expect(onDeliveryObserved).toHaveBeenCalledTimes(1));

      expect(onSystemPromptObserved).toHaveBeenCalledTimes(1);
      expect(onSystemPromptObserved).toHaveBeenCalledWith({
        observedAt: expect.any(Number),
        body: { kind: 'inline_system', text: 'SYS-BYTES' },
      });
      expect(onDeliveryObserved).toHaveBeenCalledWith({
        text: 'SYS-BYTES\n\nTASK-BYTES',
        observedAt: expect.any(Number),
      });
      expect(onDeliveryObserved.mock.calls[0]![0].text).toBe(mockRunStreamed.mock.calls[0]![0]);

      await service.stop(result.pid);
    });

    it('reports an explicit none for a blank chatroom system prompt', async () => {
      stubStream(completedTurnEvents());

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CodexSdkAgentService(deps);
      const onSystemPromptObserved = vi.fn();

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('bootstrap'),
        systemPrompt: '',
        model: TEST_MODEL_CODEX,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
        deferInitialTurn: true,
        onSystemPromptObserved,
      });

      await service.resumeTurn(result.pid, 'TASK-BYTES', vi.fn());
      await vi.waitFor(() => expect(onSystemPromptObserved).toHaveBeenCalledTimes(1));

      expect(onSystemPromptObserved).toHaveBeenCalledWith({
        observedAt: expect.any(Number),
        body: { kind: 'none' },
      });
      expect(mockRunStreamed.mock.calls[0]![0]).toBe('TASK-BYTES');

      await service.stop(result.pid);
    });

    it('reports nothing when the stream throws before yielding', async () => {
      stubStream(completedTurnEvents());
      mockRunStreamed.mockRejectedValueOnce(new Error('stream refused'));

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CodexSdkAgentService(deps);
      const onSystemPromptObserved = vi.fn();
      const onDeliveryObserved = vi.fn();

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('bootstrap'),
        systemPrompt: 'SYS-BYTES',
        model: TEST_MODEL_CODEX,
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

    it('reports a second delivery and no second system observation on the next turn', async () => {
      stubStream(completedTurnEvents());

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CodexSdkAgentService(deps);
      const onSystemPromptObserved = vi.fn();
      const onDeliveryObserved = vi.fn();

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('bootstrap'),
        systemPrompt: 'SYS-BYTES',
        model: TEST_MODEL_CODEX,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
        deferInitialTurn: true,
        onSystemPromptObserved,
      });

      await service.resumeTurn(result.pid, 'first task', onDeliveryObserved);
      await vi.waitFor(() => expect(onDeliveryObserved).toHaveBeenCalledTimes(1));

      stubStream(completedTurnEvents());
      await service.resumeTurn(result.pid, 'second task', onDeliveryObserved);
      await vi.waitFor(() => expect(onDeliveryObserved).toHaveBeenCalledTimes(2));

      expect(onSystemPromptObserved).toHaveBeenCalledTimes(1);
      expect(onDeliveryObserved.mock.calls[1]![0].text).toBe('second task');

      await service.stop(result.pid);
    });
  });

  describe('stop', () => {
    it('aborts the turn, kills the keeper, and fires onExit', async () => {
      stubStream(completedTurnEvents());

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CodexSdkAgentService(deps);

      const onAgentEnd = vi.fn();
      const onExit = vi.fn();

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'you are helpful',
        model: TEST_MODEL_CODEX,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });

      await vi.waitFor(() => expect(mockRunStreamed).toHaveBeenCalled());
      result.onAgentEnd?.(onAgentEnd);
      result.onExit(onExit);
      await vi.waitFor(() => expect(onAgentEnd).toHaveBeenCalledTimes(1));

      await service.stop(result.pid);

      await vi.waitFor(() => expect(onExit).toHaveBeenCalledTimes(1));
      expect(child.kill).toHaveBeenCalled();
    }, 10_000);
  });
});
