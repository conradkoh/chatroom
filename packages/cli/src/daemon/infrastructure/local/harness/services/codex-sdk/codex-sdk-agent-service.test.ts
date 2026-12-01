import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { describe, expect, it, vi, beforeEach, afterEach, type MockInstance } from 'vitest';

import {
  CodexSdkAgentService,
  resetCodexSdkModuleCacheForTests,
  type CodexSdkAgentServiceDeps,
} from './codex-sdk-agent-service.js';
import { resolveCodexExecutablePath } from './codex-sdk-package.js';
import { TEST_MODEL_CODEX } from '../../../../../../testing/test-models.js';
import type { HarnessActivitySignal } from '../../../../../services/agent-process-service/index.js';
import { createSpawnPrompt } from '../spawn-prompt.js';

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
  getBundledCodexSdkVersion: vi.fn(() => '0.172.0'),
  resolveCodexExecutablePath: vi.fn(() => '/tmp/codex'),
  formatCodexSdkError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
  formatCodexSdkLoadError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
}));

function createMockDeps(overrides?: Partial<CodexSdkAgentServiceDeps>): CodexSdkAgentServiceDeps {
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

function makeThread(overrides?: Record<string, unknown>) {
  return {
    id: null,
    runStreamed: mockRunStreamed,
    ...overrides,
  };
}

/**
 * A piped fake for the catalog child: EventEmitter + PassThrough stdio, with a
 * `kill` that confirms exit. `handler` answers JSON-RPC requests.
 */
function makeDiscoveryChild(handler: (request: { id: number; method?: string }) => void) {
  const child = new EventEmitter() as EventEmitter & {
    pid: number;
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    kill: ReturnType<typeof vi.fn>;
  };
  child.pid = 5_555;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = vi.fn((signal?: string) => {
    child.emit('exit', null, signal ?? 'SIGTERM');
    return true;
  });
  let buffered = '';
  child.stdin.on('data', (chunk: Buffer) => {
    buffered += chunk.toString('utf8');
    let newline = buffered.indexOf('\n');
    while (newline !== -1) {
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      if (line.trim()) handler(JSON.parse(line) as { id: number; method?: string });
      newline = buffered.indexOf('\n');
    }
  });
  return child;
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
        getBundledCodexSdkVersion: vi.fn(() => '0.172.0'),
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
        version: '0.172.0',
        major: 0,
      });
    });
  });

  describe('listModels', () => {
    it('discovers new models from the bundled runtime through the injected spawn port', async () => {
      const child = makeDiscoveryChild((request) => {
        if (request.method === 'initialize') {
          child.stdout.write(`${JSON.stringify({ id: request.id, result: {} })}\n`);
        } else if (request.method === 'model/list') {
          child.stdout.write(
            `${JSON.stringify({
              id: request.id,
              result: {
                data: [
                  {
                    model: 'future-codex',
                    hidden: false,
                    supportedReasoningEfforts: [
                      { reasoningEffort: 'high' },
                      { reasoningEffort: 'low' },
                    ],
                  },
                ],
                nextCursor: null,
              },
            })}\n`
          );
        }
      });
      const spawn = vi.fn().mockReturnValue(child);
      const service = new CodexSdkAgentService(createMockDeps({ spawn }));

      await expect(service.listModels()).resolves.toEqual([
        'openai/future-codex',
        'openai/future-codex[reasoning=low]',
        'openai/future-codex[reasoning=high]',
      ]);
      expect(spawn).toHaveBeenCalledWith(
        '/tmp/codex',
        ['app-server', '--listen', 'stdio://'],
        expect.objectContaining({ shell: false })
      );
      expect(resolveCodexExecutablePath).toHaveBeenCalled();
    });

    it('returns [] when the bundled executable cannot be resolved', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.mocked(resolveCodexExecutablePath).mockImplementationOnce(() => {
        throw new Error('missing native package');
      });
      const service = new CodexSdkAgentService(createMockDeps());

      await expect(service.listModels()).resolves.toEqual([]);
      expect(warn).toHaveBeenCalledWith('[codex-sdk] listModels failed: executable_resolution');
    });

    it('returns [] when the discovery child fails', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const child = makeDiscoveryChild(() => {
        child.emit('error', new Error('spawn failed'));
      });
      const service = new CodexSdkAgentService(
        createMockDeps({ spawn: vi.fn().mockReturnValue(child) })
      );

      await expect(service.listModels()).resolves.toEqual([]);
      expect(warn).toHaveBeenCalledWith('[codex-sdk] listModels failed: spawn');
    });

    it('returns [] when discovery times out', async () => {
      vi.useFakeTimers();
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const child = makeDiscoveryChild(() => {
        // Never answer: the handshake stalls.
      });
      const service = new CodexSdkAgentService(
        createMockDeps({ spawn: vi.fn().mockReturnValue(child) })
      );

      const promise = service.listModels();
      await vi.advanceTimersByTimeAsync(6_000);
      await expect(promise).resolves.toEqual([]);
      vi.useRealTimers();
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

    it('passes an unknown plain future model id through to thread options', async () => {
      stubStream(completedTurnEvents());

      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CodexSdkAgentService(deps);

      await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'you are helpful',
        model: 'openai/future-codex',
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });

      await vi.waitFor(() => expect(mockStartThread).toHaveBeenCalled());
      expect(mockStartThread).toHaveBeenCalledWith({
        workingDirectory: '/tmp/work',
        skipGitRepoCheck: true,
        sandboxMode: 'danger-full-access',
        networkAccessEnabled: true,
        model: 'future-codex',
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
          model: 'gpt-5.6-sol[reasoning=ultra]',
          context: SPAWN_CONTEXT,
          resolvedConvexUrl: 'http://test:3210',
        })
      ).rejects.toThrow('unsupported variant params');
      expect(deps.spawn).not.toHaveBeenCalled();
    });

    it.each(['minimal', 'persistent', 'none'])(
      'handles reasoning=%s as a saved-config value before spawn',
      async (level) => {
        const child = makeFakeChild();
        const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
        const service = new CodexSdkAgentService(deps);

        const promise = service.spawn({
          workingDir: '/tmp/work',
          prompt: createSpawnPrompt('do work'),
          systemPrompt: 'you are helpful',
          model: `gpt-5.6-sol[reasoning=${level}]`,
          context: SPAWN_CONTEXT,
          resolvedConvexUrl: 'http://test:3210',
        });

        if (level === 'none') {
          // `none` stays a saved-config no-override value: it starts, without
          // sending a reasoning option. It is never synthesized by discovery.
          await promise;
          expect(deps.spawn).toHaveBeenCalled();
          const options = mockStartThread.mock.calls.at(-1)?.[0] as Record<string, unknown>;
          expect(options.model).toBe('gpt-5.6-sol');
          expect(options).not.toHaveProperty('modelReasoningEffort');
        } else {
          await expect(promise).rejects.toThrow('unsupported variant params');
          expect(deps.spawn).not.toHaveBeenCalled();
        }
      }
    );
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
