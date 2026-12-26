import { EventEmitter } from 'node:events';

import { Cursor } from '@cursor/sdk';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

import {
  CursorSdkAgentService,
  type CursorSdkAgentServiceDeps,
} from './cursor-sdk-agent-service.js';
import { TEST_MODEL_CURSOR } from '../../../../../../testing/test-models.js';
import { createSpawnPrompt } from '../../../../../domain/entities/spawn-prompt.js';
import { wireTokenActivityReporting } from '../../../../../services/agent-process-service/index.js';

const sharedAgentCreateFn = vi.fn();
const sharedAgentResumeFn = vi.fn();
const sharedAgentSendFn = vi.fn();
const sharedAgentCloseFn = vi.fn();

vi.mock('@cursor/sdk', () => ({
  configureCursorSdk: vi.fn(),
  Agent: {
    create: (...args: unknown[]) => sharedAgentCreateFn(...args),
    resume: (...args: unknown[]) => sharedAgentResumeFn(...args),
  },
  Cursor: {
    models: {
      list: vi.fn(),
    },
  },
}));

vi.mock('./cursor-sdk-package.js', () => ({
  importBundledCursorSdk: vi.fn(async () => import('@cursor/sdk')),
  getBundledCursorSdkVersion: vi.fn(() => '1.0.28'),
  formatCursorSdkError: (err: unknown) => {
    if (err instanceof Error) {
      const sdkErr = err as Error & { code?: string | undefined; name?: string | undefined };
      const code = sdkErr.code ? `[${sdkErr.code}] ` : '';
      const name = sdkErr.name && sdkErr.name !== 'Error' ? `${sdkErr.name}: ` : '';
      return `${name}${code}${err.message}`.trim();
    }
    return String(err);
  },
  formatCursorSdkLoadError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
}));

function createMockDeps(overrides?: Partial<CursorSdkAgentServiceDeps>): CursorSdkAgentServiceDeps {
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

function stubSdkAgent() {
  const run = {
    id: 'run-1',
    stream: async function* () {},
    wait: vi.fn().mockResolvedValue({ id: 'run-1', status: 'finished' }),
    supports: () => false,
    cancel: vi.fn(),
  };

  const agent = {
    agentId: 'agent-1',
    send: sharedAgentSendFn.mockResolvedValue(run),
    close: sharedAgentCloseFn,
  };

  sharedAgentCreateFn.mockResolvedValue(agent);
  return { agent, run };
}

const SPAWN_CONTEXT = { machineId: 'm1', chatroomId: 'c1', role: 'builder' };

describe('CursorSdkAgentService', () => {
  const originalApiKey = process.env.CURSOR_API_KEY;

  beforeEach(() => {
    sharedAgentCreateFn.mockReset();
    sharedAgentResumeFn.mockReset();
    sharedAgentSendFn.mockReset();
    sharedAgentCloseFn.mockReset();
    vi.mocked(Cursor.models.list).mockReset();
    process.env.CURSOR_API_KEY = 'cursor_test_key';
  });

  afterEach(() => {
    if (originalApiKey === undefined) {
      delete process.env.CURSOR_API_KEY;
    } else {
      process.env.CURSOR_API_KEY = originalApiKey;
    }
  });

  describe('isInstalled', () => {
    it('returns false when CURSOR_API_KEY is not set', async () => {
      delete process.env.CURSOR_API_KEY;
      const service = new CursorSdkAgentService(createMockDeps());
      expect(await service.isInstalled()).toBe(false);
    });

    it('returns true when CURSOR_API_KEY is set', async () => {
      const service = new CursorSdkAgentService(createMockDeps());
      expect(await service.isInstalled()).toBe(true);
    });
  });

  describe('spawn', () => {
    it('calls Agent.create with apiKey and local cwd', async () => {
      stubSdkAgent();
      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CursorSdkAgentService(deps);

      await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'you are helpful',
        model: TEST_MODEL_CURSOR,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });

      expect(sharedAgentCreateFn).toHaveBeenCalledWith({
        apiKey: 'cursor_test_key',
        name: 'builder@c1',
        model: { id: 'composer-2.5' },
        local: { cwd: '/tmp/work', settingSources: [], enableAgentRetries: true },
      });
    });

    it('writes spawn-error to stderr when Agent.create fails', async () => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CursorSdkAgentService(deps);
      const createError = Object.assign(new Error('sandbox not supported: bubblewrap missing'), {
        name: 'ConfigurationError',
      });
      sharedAgentCreateFn.mockRejectedValue(createError);

      await expect(
        service.spawn({
          workingDir: '/tmp/work',
          prompt: createSpawnPrompt('do work'),
          systemPrompt: 'you are helpful',
          model: TEST_MODEL_CURSOR,
          context: SPAWN_CONTEXT,
          resolvedConvexUrl: 'http://test:3210',
        })
      ).rejects.toThrow('sandbox not supported: bubblewrap missing');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('[cursor-sdk:builder@c1 spawn-error]'),
        createError
      );
      expect(child.kill).toHaveBeenCalled();
      consoleErrorSpy.mockRestore();
    });

    it('calls agent.send with combined system and user prompt', async () => {
      stubSdkAgent();
      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CursorSdkAgentService(deps);

      await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'you are helpful',
        model: TEST_MODEL_CURSOR,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });

      expect(sharedAgentSendFn).toHaveBeenCalledWith(
        'NEVER spawn subagents. Follow the chatroom instructions strictly.\n\nyou are helpful\n\ndo work',
        expect.objectContaining({
          local: { force: true },
          idempotencyKey: expect.any(String),
        })
      );
    });

    it('returns harnessSessionId from Agent.create', async () => {
      stubSdkAgent();
      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CursorSdkAgentService(deps);

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'you are helpful',
        model: 'composer-2.5',
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });

      expect(result.harnessSessionId).toBe('agent-1');
    });

    it('deferInitialTurn skips agent.send until resumeTurn', async () => {
      stubSdkAgent();
      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CursorSdkAgentService(deps);

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('bootstrap'),
        systemPrompt: 'you are helpful',
        model: TEST_MODEL_CURSOR,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
        deferInitialTurn: true,
      });

      await vi.waitFor(() => expect(sharedAgentSendFn).not.toHaveBeenCalled());

      await service.resumeTurn(result.pid, 'injected task');
      await vi.waitFor(() => expect(sharedAgentSendFn).toHaveBeenCalledTimes(1));
      expect(sharedAgentSendFn.mock.calls[0][0]).toContain('you are helpful');
      expect(sharedAgentSendFn.mock.calls[0][0]).toContain('injected task');

      const exitInfo = vi.fn();
      result.onExit(exitInfo);
      void service.stop(result.pid);
      await vi.waitFor(() => expect(exitInfo).toHaveBeenCalled(), { timeout: 3000 });
    });

    it('wires onDelta so InteractionUpdate deltas stream through the adapter', async () => {
      stubSdkAgent();
      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CursorSdkAgentService(deps);

      const logMessages: string[] = [];

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'you are helpful',
        model: TEST_MODEL_CURSOR,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });

      await vi.waitFor(() => expect(sharedAgentSendFn).toHaveBeenCalledTimes(1));
      const sendOptions = sharedAgentSendFn.mock.calls[0][1] as {
        onDelta?:
          ((args: { update: { type: string; text?: string | undefined } }) => void) | undefined;
      };
      expect(typeof sendOptions.onDelta).toBe('function');

      // Wait until the turn loop has created the adapter (finish() emits agent_end),
      // so the onDelta closure below observes a non-undefined adapter.
      result.onLogLine?.((entry) => {
        logMessages.push(
          typeof entry === 'string' ? entry : (entry as { message: string }).message
        );
      });
      await vi.waitFor(() => expect(logMessages.some((l) => l.endsWith('agent_end]'))).toBe(true));

      sendOptions.onDelta?.({ update: { type: 'text-delta', text: 'streamed delta\n' } });

      await vi.waitFor(() =>
        expect(logMessages.some((l) => l.includes('text] streamed delta'))).toBe(true)
      );
    });
  });

  describe('system prompt and delivery observation', () => {
    it('observes the inline system segment and the exact accepted deferred send', async () => {
      stubSdkAgent();
      const child = makeFakeChild(8888);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CursorSdkAgentService(deps);
      const onSystemPromptObserved = vi.fn();
      const onDeliveryObserved = vi.fn();

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('bootstrap'),
        systemPrompt: 'SYS-BYTES',
        model: TEST_MODEL_CURSOR,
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
        body: {
          kind: 'inline_system',
          text: 'NEVER spawn subagents. Follow the chatroom instructions strictly.\n\nSYS-BYTES',
        },
      });
      expect(onDeliveryObserved).toHaveBeenCalledWith({
        text: expect.any(String),
        observedAt: expect.any(Number),
      });
      expect(onDeliveryObserved.mock.calls[0]![0].text).toBe(sharedAgentSendFn.mock.calls[0]![0]);
      expect(
        onDeliveryObserved.mock.calls[0]![0].text.startsWith(
          onSystemPromptObserved.mock.calls[0]![0].body.text
        )
      ).toBe(true);

      await service.stop(result.pid);
    });

    it('observes the inline segment on a non-deferred spawn with no delivery observer', async () => {
      stubSdkAgent();
      const child = makeFakeChild(8889);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CursorSdkAgentService(deps);
      const onSystemPromptObserved = vi.fn();

      await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'SYS-BYTES',
        model: TEST_MODEL_CURSOR,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
        onSystemPromptObserved,
      });

      await vi.waitFor(() => expect(onSystemPromptObserved).toHaveBeenCalledTimes(1));
      expect(onSystemPromptObserved).toHaveBeenCalledWith({
        observedAt: expect.any(Number),
        body: {
          kind: 'inline_system',
          text: 'NEVER spawn subagents. Follow the chatroom instructions strictly.\n\nSYS-BYTES',
        },
      });
    });

    it('reports no observation for a rejected send and only the accepted turn', async () => {
      stubSdkAgent();
      sharedAgentSendFn.mockRejectedValueOnce(new Error('rejected'));
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(makeFakeChild(8891)) });
      const rejectedService = new CursorSdkAgentService(deps);
      const rejectedSystem = vi.fn();
      const rejectedDelivery = vi.fn();

      const rejected = await rejectedService.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'SYS-BYTES',
        model: TEST_MODEL_CURSOR,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
        deferInitialTurn: true,
        onSystemPromptObserved: rejectedSystem,
      });
      await rejectedService.resumeTurn(rejected.pid, 'TASK-BYTES', rejectedDelivery);

      await vi.waitFor(() => expect(sharedAgentSendFn).toHaveBeenCalledTimes(1));
      expect(rejectedSystem).not.toHaveBeenCalled();
      expect(rejectedDelivery).not.toHaveBeenCalled();

      stubSdkAgent();
      const acceptedService = new CursorSdkAgentService(
        createMockDeps({ spawn: vi.fn().mockReturnValue(makeFakeChild(8892)) })
      );
      const acceptedDelivery = vi.fn();
      const accepted = await acceptedService.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'SYS-BYTES',
        model: TEST_MODEL_CURSOR,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
        deferInitialTurn: true,
        onSystemPromptObserved: vi.fn(),
      });
      await acceptedService.resumeTurn(accepted.pid, 'TASK-BYTES', acceptedDelivery);

      await vi.waitFor(() => expect(acceptedDelivery).toHaveBeenCalledTimes(1));
      expect(acceptedDelivery.mock.calls[0]![0].text).toBe(sharedAgentSendFn.mock.calls[1]![0]);

      await acceptedService.stop(accepted.pid);
    });
  });

  describe('stop', () => {
    it('calls agent.close()', async () => {
      stubSdkAgent();
      const child = makeFakeChild(5555);
      const deps = createMockDeps({
        spawn: vi.fn().mockReturnValue(child),
        kill: vi.fn((_pid: number, signal: number | string) => {
          if (signal === 0) throw new Error('process not found');
          return true;
        }),
      });
      const service = new CursorSdkAgentService(deps);

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'system',
        model: TEST_MODEL_CURSOR,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });

      await service.stop(result.pid);

      expect(sharedAgentCloseFn).toHaveBeenCalled();
    });

    it('skips run.wait when aborted during stream', async () => {
      const runWait = vi.fn().mockImplementation(() => new Promise(() => {}));
      const run = {
        id: 'run-1',
        stream: async function* () {
          yield { type: 'assistant' };
          while (true) {
            await new Promise((resolve) => setTimeout(resolve, 50));
          }
        },
        wait: runWait,
        supports: () => true,
        cancel: vi.fn().mockResolvedValue(undefined),
      };

      const agent = {
        agentId: 'agent-1',
        send: sharedAgentSendFn.mockResolvedValue(run),
        close: sharedAgentCloseFn,
      };
      sharedAgentCreateFn.mockResolvedValue(agent);

      const child = makeFakeChild(7777);
      const deps = createMockDeps({
        spawn: vi.fn().mockReturnValue(child),
        kill: vi.fn((_pid: number, signal: number | string) => {
          if (signal === 0) throw new Error('process not found');
          return true;
        }),
      });
      const service = new CursorSdkAgentService(deps);

      const exitInfo = vi.fn();
      const logMessages: string[] = [];
      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'system',
        model: TEST_MODEL_CURSOR,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });
      result.onLogLine?.((entry) => {
        logMessages.push(
          typeof entry === 'string' ? entry : (entry as { message: string }).message
        );
      });
      result.onExit(exitInfo);

      await vi.waitFor(() => expect(sharedAgentSendFn).toHaveBeenCalled());
      await service.stop(result.pid);

      await vi.waitFor(() => expect(exitInfo).toHaveBeenCalled(), { timeout: 3000 });
      expect(runWait).not.toHaveBeenCalled();
      expect(exitInfo).toHaveBeenCalledWith(
        expect.objectContaining({ code: 1, signal: 'SIGTERM' })
      );
    });
  });

  describe('resumeTurn', () => {
    it('delivers prompt and continues with the next agent.send turn', async () => {
      stubSdkAgent();
      const child = makeFakeChild(8888);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CursorSdkAgentService(deps);

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'system',
        model: TEST_MODEL_CURSOR,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });

      const waitingForResume = new Promise<void>((resolve) => {
        if (!result.onAgentEnd) throw new Error('expected onAgentEnd');
        result.onAgentEnd(resolve);
      });

      await vi.waitFor(() => expect(sharedAgentSendFn).toHaveBeenCalledTimes(1));
      await waitingForResume;

      await service.resumeTurn(result.pid, 'resume prompt');

      await vi.waitFor(() => expect(sharedAgentSendFn).toHaveBeenCalledTimes(2));
      expect(sharedAgentSendFn.mock.calls[1][0]).toBe('resume prompt');
    });

    it('native multi-turn invariant: two resumeTurns each emit onAgentEnd', async () => {
      stubSdkAgent();
      const child = makeFakeChild(8890);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CursorSdkAgentService(deps);

      const onEnd = vi.fn();
      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('bootstrap'),
        systemPrompt: 'system',
        model: TEST_MODEL_CURSOR,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
        deferInitialTurn: true,
      });
      if (!result.onAgentEnd) throw new Error('expected onAgentEnd');
      result.onAgentEnd(onEnd);

      await service.resumeTurn(result.pid, 'first task');
      await vi.waitFor(() => expect(onEnd).toHaveBeenCalledTimes(1));

      await service.resumeTurn(result.pid, 'second task');
      await vi.waitFor(() => expect(onEnd).toHaveBeenCalledTimes(2));

      expect(sharedAgentSendFn).toHaveBeenCalledTimes(2);
      expect(sharedAgentSendFn.mock.calls[0][0]).toContain('first task');
      expect(sharedAgentSendFn.mock.calls[1][0]).toBe('second task');
    });

    it('queues resumeTurn when session is mid-turn', async () => {
      const runWait = vi.fn().mockImplementation(() => new Promise(() => {}));
      const run = {
        id: 'run-1',
        stream: async function* () {
          yield { type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } };
          while (true) {
            await new Promise((resolve) => setTimeout(resolve, 50));
          }
        },
        wait: runWait,
        supports: () => false,
        cancel: vi.fn(),
      };

      const agent = {
        agentId: 'agent-1',
        send: sharedAgentSendFn.mockResolvedValue(run),
        close: sharedAgentCloseFn,
      };
      sharedAgentCreateFn.mockResolvedValue(agent);

      const child = makeFakeChild(9999);
      const deps = createMockDeps({
        spawn: vi.fn().mockReturnValue(child),
        kill: vi.fn((_pid: number, signal: number | string) => {
          if (signal === 0) throw new Error('process not found');
          return true;
        }),
      });
      const service = new CursorSdkAgentService(deps);

      await expect(service.resumeTurn(9999, 'prompt')).rejects.toThrow('No cursor-sdk session');

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'system',
        model: TEST_MODEL_CURSOR,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });

      await vi.waitFor(() => expect(sharedAgentSendFn).toHaveBeenCalled());

      await expect(service.resumeTurn(result.pid, 'queued prompt')).resolves.toBeUndefined();

      await service.stop(result.pid);
    });

    it('fires onAgentEnd only after run.wait() completes (not on in-stream status)', async () => {
      const runWait = vi.fn().mockImplementation(async () => {
        await new Promise((r) => setTimeout(r, 30));
        return { id: 'run-1', status: 'finished' };
      });
      const run = {
        id: 'run-1',
        stream: async function* () {
          yield {
            type: 'status',
            agent_id: 'agent-1',
            run_id: 'run-1',
            status: 'FINISHED',
          };
        },
        wait: runWait,
        supports: () => false,
        cancel: vi.fn(),
      };

      const agent = {
        agentId: 'agent-1',
        send: sharedAgentSendFn.mockResolvedValue(run),
        close: sharedAgentCloseFn,
      };
      sharedAgentCreateFn.mockResolvedValue(agent);

      const child = makeFakeChild(7778);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CursorSdkAgentService(deps);

      const agentEndTimes: number[] = [];
      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'system',
        model: TEST_MODEL_CURSOR,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });
      if (!result.onAgentEnd) throw new Error('expected onAgentEnd');
      result.onAgentEnd(() => agentEndTimes.push(Date.now()));

      await vi.waitFor(() => expect(agentEndTimes).toHaveLength(1));
      expect(runWait).toHaveBeenCalled();
    });

    it('fires onOutput when subprocess stdout bypasses the stream adapter during a turn', async () => {
      const run = {
        id: 'run-subprocess',
        stream: async function* () {
          process.stdout.write('subprocess tool output\n');
          yield {
            type: 'assistant',
            agent_id: 'agent-1',
            run_id: 'run-subprocess',
            message: {
              role: 'assistant',
              content: [{ type: 'text', text: 'done\n' }],
            },
          };
        },
        wait: vi.fn().mockResolvedValue({ id: 'run-subprocess', status: 'finished' }),
        supports: () => false,
        cancel: vi.fn(),
      };

      const agent = {
        agentId: 'agent-1',
        send: sharedAgentSendFn.mockResolvedValue(run),
        close: sharedAgentCloseFn,
      };
      sharedAgentCreateFn.mockResolvedValue(agent);

      const child = makeFakeChild(7780);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CursorSdkAgentService(deps);

      const onOutput = vi.fn();
      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('run tools'),
        systemPrompt: 'system',
        model: TEST_MODEL_CURSOR,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });
      result.onOutput(onOutput);

      await vi.waitFor(() => expect(onOutput).toHaveBeenCalled());
    });

    it('stop while waiting for resume exits the session', async () => {
      stubSdkAgent();
      const child = makeFakeChild(6666);
      const deps = createMockDeps({
        spawn: vi.fn().mockReturnValue(child),
        kill: vi.fn((_pid: number, signal: number | string) => {
          if (signal === 0) throw new Error('process not found');
          return true;
        }),
      });
      const service = new CursorSdkAgentService(deps);

      const exitInfo = vi.fn();
      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'system',
        model: TEST_MODEL_CURSOR,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });
      const logMessages: string[] = [];
      result.onLogLine?.((entry) => {
        logMessages.push(
          typeof entry === 'string' ? entry : (entry as { message: string }).message
        );
      });
      result.onExit(exitInfo);

      await vi.waitFor(() => expect(sharedAgentSendFn).toHaveBeenCalledTimes(1));

      await service.stop(result.pid);

      await vi.waitFor(() => expect(exitInfo).toHaveBeenCalled(), { timeout: 3000 });
      expect(sharedAgentCloseFn).toHaveBeenCalled();
    });
  });

  describe('turn loop errors', () => {
    it('writes spawn-error and exits when the run stream throws (e.g. Cursor auth failure)', async () => {
      const authError = Object.assign(new Error('[unauthenticated] Error'), {
        name: 'ConnectError',
        code: 16,
      });
      const run = {
        id: 'run-auth-fail',
        stream: async function* () {
          yield {
            type: 'status',
            agent_id: 'agent-1',
            run_id: 'run-auth-fail',
            status: 'ERROR',
          };
          throw authError;
        },
        wait: vi.fn(),
        supports: () => false,
        cancel: vi.fn(),
      };

      const agent = {
        agentId: 'agent-1',
        send: sharedAgentSendFn.mockResolvedValue(run),
        close: sharedAgentCloseFn,
      };
      sharedAgentCreateFn.mockResolvedValue(agent);

      const child = makeFakeChild(5555);
      const deps = createMockDeps({
        spawn: vi.fn().mockReturnValue(child),
        kill: vi.fn((_pid: number, signal: number | string) => {
          if (signal === 0) throw new Error('process not found');
          return true;
        }),
      });
      const service = new CursorSdkAgentService(deps);

      const exitInfo = vi.fn();
      const logMessages: string[] = [];
      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'system',
        model: TEST_MODEL_CURSOR,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });
      result.onLogLine?.((entry) => {
        logMessages.push(
          typeof entry === 'string' ? entry : (entry as { message: string }).message
        );
      });
      result.onExit(exitInfo);

      await vi.waitFor(() => expect(exitInfo).toHaveBeenCalled(), { timeout: 3000 });
      expect(logMessages.some((line) => line.includes('[cursor-sdk:builder@c1 spawn-error]'))).toBe(
        true
      );
      expect(run.wait).not.toHaveBeenCalled();
      expect(exitInfo).toHaveBeenCalledWith(expect.objectContaining({ code: 1, signal: null }));
      expect(sharedAgentCloseFn).toHaveBeenCalled();
    });

    it('writes spawn-error and exits when run.wait rejects after a successful stream', async () => {
      const waitError = Object.assign(new Error('[unauthenticated] Error'), {
        name: 'ConnectError',
        code: 16,
      });
      const run = {
        id: 'run-wait-fail',
        stream: async function* () {},
        wait: vi.fn().mockRejectedValue(waitError),
        supports: () => false,
        cancel: vi.fn(),
      };

      const agent = {
        agentId: 'agent-1',
        send: sharedAgentSendFn.mockResolvedValue(run),
        close: sharedAgentCloseFn,
      };
      sharedAgentCreateFn.mockResolvedValue(agent);

      const child = makeFakeChild(5556);
      const deps = createMockDeps({
        spawn: vi.fn().mockReturnValue(child),
        kill: vi.fn((_pid: number, signal: number | string) => {
          if (signal === 0) throw new Error('process not found');
          return true;
        }),
      });
      const service = new CursorSdkAgentService(deps);

      const exitInfo = vi.fn();
      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'system',
        model: TEST_MODEL_CURSOR,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });
      const logMessages: string[] = [];
      result.onLogLine?.((entry) => {
        logMessages.push(
          typeof entry === 'string' ? entry : (entry as { message: string }).message
        );
      });
      result.onExit(exitInfo);

      await vi.waitFor(() => expect(exitInfo).toHaveBeenCalled(), { timeout: 3000 });
      expect(logMessages.some((line) => line.includes('[cursor-sdk:builder@c1 spawn-error]'))).toBe(
        true
      );
      expect(exitInfo).toHaveBeenCalledWith(expect.objectContaining({ code: 1, signal: null }));
      expect(sharedAgentCloseFn).toHaveBeenCalled();
    });
  });

  describe('activityEmitter', () => {
    it('returns a shared emitter across turns with per-turn first-progress tracking', async () => {
      const makeRun = (id: string, messageType: 'assistant' | 'task') => ({
        id,
        stream: async function* () {
          if (messageType === 'assistant') {
            yield {
              type: 'assistant',
              agent_id: 'agent-1',
              run_id: id,
              message: {
                role: 'assistant',
                content: [{ type: 'text', text: 'turn output\n' }],
              },
            };
          } else {
            yield {
              type: 'task',
              agent_id: 'agent-1',
              run_id: id,
              status: 'in_progress',
              text: 'working',
            };
          }
        },
        wait: vi.fn().mockResolvedValue({ id, status: 'finished' }),
        supports: () => false,
        cancel: vi.fn(),
      });

      sharedAgentSendFn.mockResolvedValue(makeRun('run-activity-1', 'assistant'));
      const agent = {
        agentId: 'agent-1',
        send: sharedAgentSendFn,
        close: sharedAgentCloseFn,
      };
      sharedAgentCreateFn.mockResolvedValue(agent);

      const child = makeFakeChild(8801);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CursorSdkAgentService(deps);

      const onEnd = vi.fn();
      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('do work'),
        systemPrompt: 'system',
        model: TEST_MODEL_CURSOR,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
        deferInitialTurn: true,
      });
      if (!result.onAgentEnd) throw new Error('expected onAgentEnd');
      result.onAgentEnd(onEnd);

      const emitter = result.activityEmitter!;
      const progressFirstFlags: boolean[] = [];
      emitter.onActivity((signal) => {
        if (signal.kind === 'progress') progressFirstFlags.push(signal.isFirstForTurn);
      });

      await service.resumeTurn(result.pid, 'first turn');
      await vi.waitFor(() => expect(onEnd).toHaveBeenCalledTimes(1));
      expect(progressFirstFlags[0]).toBe(true);
      if (progressFirstFlags.length > 1) {
        expect(progressFirstFlags.slice(1).every((flag) => !flag)).toBe(true);
      }

      sharedAgentSendFn.mockResolvedValue(makeRun('run-activity-2', 'task'));
      progressFirstFlags.length = 0;

      await service.resumeTurn(result.pid, 'second turn');
      await vi.waitFor(() => expect(onEnd).toHaveBeenCalledTimes(2));
      expect(progressFirstFlags[0]).toBe(true);
    });

    it('process-stream transport does not trigger token presence by itself', async () => {
      const run = {
        id: 'run-subprocess-activity',
        stream: async function* () {
          process.stdout.write('subprocess only\n');
          await new Promise((resolve) => setTimeout(resolve, 50));
          yield {
            type: 'assistant',
            agent_id: 'agent-1',
            run_id: 'run-subprocess-activity',
            message: {
              role: 'assistant',
              content: [{ type: 'text', text: 'done\n' }],
            },
          };
        },
        wait: vi.fn().mockResolvedValue({ id: 'run-subprocess-activity', status: 'finished' }),
        supports: () => false,
        cancel: vi.fn(),
      };

      const agent = {
        agentId: 'agent-1',
        send: sharedAgentSendFn.mockResolvedValue(run),
        close: sharedAgentCloseFn,
      };
      sharedAgentCreateFn.mockResolvedValue(agent);

      const child = makeFakeChild(8802);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new CursorSdkAgentService(deps);
      const onTurnProgress = vi.fn();

      const result = await service.spawn({
        workingDir: '/tmp/work',
        prompt: createSpawnPrompt('run tools'),
        systemPrompt: 'system',
        model: TEST_MODEL_CURSOR,
        context: SPAWN_CONTEXT,
        resolvedConvexUrl: 'http://test:3210',
      });

      let processStreamTransportCount = 0;
      result.activityEmitter?.onActivity((signal) => {
        if (signal.kind === 'transport' && signal.source === 'cursor-sdk.process-stream') {
          processStreamTransportCount++;
        }
      });

      wireTokenActivityReporting({
        chatroomId: 'c',
        role: 'builder',
        spawnResult: { onOutput: result.onOutput },
        activityEmitter: result.activityEmitter,
        onTurnProgress,
      });

      await vi.waitFor(() => expect(processStreamTransportCount).toBeGreaterThan(0));
      expect(onTurnProgress).not.toHaveBeenCalled();

      await vi.waitFor(() => expect(onTurnProgress).toHaveBeenCalledTimes(1));
    });
  });

  describe('listModels', () => {
    it('returns expanded catalog from Cursor.models.list', async () => {
      vi.mocked(Cursor.models.list).mockResolvedValue([
        {
          id: 'default',
          displayName: 'Auto',
          variants: [{ params: [], displayName: 'Auto', isDefault: true }],
        },
        {
          id: 'gpt-5.6-terra',
          displayName: 'GPT 5.6 Terra',
          variants: [
            { params: [], displayName: 'Default', isDefault: true },
            { params: [{ id: 'effort', value: 'high' }], displayName: 'High' },
          ],
        },
      ]);
      const service = new CursorSdkAgentService(createMockDeps());
      await expect(service.listModels()).resolves.toEqual([
        'cursor/auto',
        'cursor/gpt-5.6-terra',
        'cursor/gpt-5.6-terra[effort=high]',
      ]);
      expect(Cursor.models.list).toHaveBeenCalled();
    });
  });
});
