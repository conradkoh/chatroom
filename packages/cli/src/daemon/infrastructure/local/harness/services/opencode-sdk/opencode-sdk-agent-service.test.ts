import { EventEmitter } from 'node:events';

import { OpenCode } from '@opencode/client';
import { Effect } from 'effect';
import { describe, expect, it, vi, beforeEach, afterEach, type MockInstance } from 'vitest';

import * as opencodeCatalog from './opencode-model-catalog.js';
import {
  OpenCodeSdkAgentService,
  type OpenCodeSdkAgentServiceDeps,
} from './opencode-sdk-agent-service.js';
import { startSessionEventForwarder as realStartForwarder } from './session-event-forwarder.js';
import { InMemorySessionMetadataStore, type SessionMetadata } from './session-metadata-store.js';
import { TEST_MODEL_OPENCODE } from '../../../../../../testing/test-models.js';
import type { HarnessActivitySignal } from '../../../../../services/agent-process-service/index.js';
import {
  installBreakoutExecTargets,
  type BreakoutExecTarget,
} from '../../../breakout/breakout-exec-target.js';
import { getBreakoutWorkspaceDir } from '../../../breakout/breakout-paths.js';
import {
  createFakeDockerCli,
  type FakeDockerCli,
} from '../../../breakout/testing/fake-docker-cli.js';
import type { SpawnContext } from '../remote-agent-service.js';
import { createSpawnPrompt } from '../spawn-prompt.js';

// ---------------------------------------------------------------------------
// Spawn lifecycle helpers
// ---------------------------------------------------------------------------

function createMockDeps(
  overrides?: Partial<OpenCodeSdkAgentServiceDeps>
): OpenCodeSdkAgentServiceDeps {
  return {
    execSync: vi.fn(),
    spawn: vi.fn(),
    kill: vi.fn(),
    sessionMetadataStore: new InMemorySessionMetadataStore(),
    ...overrides,
  };
}

/** `which opencode` answered "not installed": a classified terminal miss, so no retries. */
function missingHostOpencode() {
  return vi.fn(() => {
    const err = new Error('Command failed: which opencode') as Error & {
      status?: number | undefined;
      stderr?: Buffer | undefined;
    };
    err.status = 1;
    err.stderr = Buffer.from('');
    throw err;
  });
}

const sharedInterruptFn = vi.fn();
const sharedCreateFn = vi.fn();
const sharedGetFn = vi.fn();
const sharedPromptFn = vi.fn();
const sharedSwitchAgentFn = vi.fn();
const sharedSwitchModelFn = vi.fn();
const sharedInstructionPutFn = vi.fn();
const sharedEventSubscribeFn = vi.fn();
const sharedAgentListFn = vi.fn();
const sharedLocationGetFn = vi.fn();

/**
 * Construct an opencode AgentInfo fixture for tests. The defaults match the
 * shape returned by `client.agent.list()` while keeping per-test overrides
 * focused on the fields a given test actually cares about (name, mode, system).
 */
function makeAgent(
  name: string,
  mode: 'subagent' | 'primary' | 'all',
  system?: string,
  hidden = false
) {
  return {
    id: name,
    name,
    mode,
    hidden,
    request: {},
    permissions: [],
    ...(system !== undefined ? { system } : {}),
  };
}

const DEFAULT_AGENTS = [
  makeAgent('build', 'primary', 'BUILTIN_BUILD_PROMPT'),
  makeAgent('planner', 'primary', 'BUILTIN_PLANNER_PROMPT'),
  makeAgent('subagent-helper', 'subagent', 'SUBAGENT'),
];

vi.mock('@opencode/client', () => ({
  OpenCode: {
    make: vi.fn(() => ({
      session: {
        create: sharedCreateFn,
        get: sharedGetFn,
        interrupt: sharedInterruptFn,
        prompt: sharedPromptFn,
        switchAgent: sharedSwitchAgentFn,
        switchModel: sharedSwitchModelFn,
        instructions: { entry: { put: sharedInstructionPutFn } },
      },
      agent: { list: sharedAgentListFn },
      event: { subscribe: sharedEventSubscribeFn },
      location: { get: sharedLocationGetFn },
    })),
  },
}));

/** Build a fake child process with EventEmitter-backed stdout/stderr/exit. */
function makeFakeChild(pid = 4321) {
  const stdout = new EventEmitter() as EventEmitter & {
    removeListener: typeof EventEmitter.prototype.removeListener;
    pipe: ReturnType<typeof vi.fn>;
  };
  stdout.pipe = vi.fn();
  const stderr = new EventEmitter() as EventEmitter & {
    removeListener: typeof EventEmitter.prototype.removeListener;
    pipe: ReturnType<typeof vi.fn>;
  };
  stderr.pipe = vi.fn();
  const child = new EventEmitter() as EventEmitter & {
    pid: number;
    stdout: EventEmitter;
    stderr: EventEmitter;
    kill: ReturnType<typeof vi.fn>;
  };
  child.pid = pid;
  child.stdout = stdout;
  child.stderr = stderr;
  child.kill = vi.fn();
  return child;
}

const NEVER_STREAM = () =>
  (async function* () {
    await new Promise(() => {});
  })();

function stubSdkClient(overrides?: {
  sessionCreateResult?: { id?: string | undefined };
  sessionCreateThrows?: Error;
  promptThrows?: Error;
  subscribeStream?: AsyncIterable<unknown>;
}) {
  sharedCreateFn.mockReset();
  sharedGetFn.mockReset();
  sharedPromptFn.mockReset();
  sharedInterruptFn.mockReset();
  sharedSwitchAgentFn.mockReset();
  sharedSwitchModelFn.mockReset();
  sharedInstructionPutFn.mockReset();
  sharedEventSubscribeFn.mockReset();
  sharedAgentListFn.mockReset();
  sharedLocationGetFn.mockReset();
  sharedLocationGetFn.mockResolvedValue({});

  sharedCreateFn.mockImplementation(
    overrides?.sessionCreateThrows
      ? () => Promise.reject(overrides.sessionCreateThrows)
      : () => Promise.resolve(overrides?.sessionCreateResult ?? { id: 'sess-1' })
  );
  sharedPromptFn.mockImplementation(
    overrides?.promptThrows
      ? () => Promise.reject(overrides.promptThrows)
      : () => Promise.resolve({})
  );
  sharedInterruptFn.mockResolvedValue({});
  sharedSwitchAgentFn.mockResolvedValue(undefined);
  sharedSwitchModelFn.mockResolvedValue(undefined);
  sharedInstructionPutFn.mockResolvedValue(undefined);
  sharedEventSubscribeFn.mockImplementation(() => overrides?.subscribeStream ?? NEVER_STREAM());
  sharedAgentListFn.mockImplementation(() => Promise.resolve({ data: DEFAULT_AGENTS }));

  sharedGetFn.mockResolvedValue({ id: 'sess-1' });

  return {
    create: sharedCreateFn,
    get: sharedGetFn,
    prompt: sharedPromptFn,
    interrupt: sharedInterruptFn,
    instructionPut: sharedInstructionPutFn,
    agentList: sharedAgentListFn,
  };
}

/** The full client a spawned or resumed session talks to: session, agent, events and location. */
function stubFullClient() {
  vi.mocked(OpenCode.make).mockImplementation(
    () =>
      ({
        session: {
          create: sharedCreateFn,
          get: sharedGetFn,
          interrupt: sharedInterruptFn,
          prompt: sharedPromptFn,
          switchAgent: sharedSwitchAgentFn,
          switchModel: sharedSwitchModelFn,
          instructions: { entry: { put: sharedInstructionPutFn } },
        },
        agent: { list: sharedAgentListFn },
        event: { subscribe: sharedEventSubscribeFn },
        location: { get: sharedLocationGetFn },
      }) as unknown as ReturnType<typeof OpenCode.make>
  );
}

function stubSdkClientForStop(overrides?: { interruptThrows?: Error | undefined }) {
  sharedInterruptFn.mockImplementation(
    overrides?.interruptThrows
      ? () => Promise.reject(overrides.interruptThrows)
      : () => Promise.resolve()
  );
  return { interrupt: sharedInterruptFn };
}

const SPAWN_CONTEXT: SpawnContext = { machineId: 'm1', chatroomId: 'c1', role: 'builder' };

function spawnOptions(
  overrides?: {
    model?: string | undefined;
    systemPrompt?: string | undefined;
    prompt?: string | undefined;
  },
  contextOverride?: Partial<SpawnContext>
) {
  return {
    workingDir: '/tmp/test',
    prompt: createSpawnPrompt(overrides?.prompt ?? 'do the thing'),
    systemPrompt: overrides?.systemPrompt ?? 'you are a helpful builder',
    model: overrides && 'model' in overrides ? overrides.model : TEST_MODEL_OPENCODE,
    context: { ...SPAWN_CONTEXT, ...contextOverride },
    resolvedConvexUrl: 'http://test:3210',
  };
}

describe('OpenCodeSdkAgentService', () => {
  let stderrWriteSpy: MockInstance<typeof process.stderr.write>;

  beforeEach(() => {
    stderrWriteSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    stderrWriteSpy.mockRestore();
  });

  describe('isInstalled', () => {
    it('returns true when the opencode CLI is on PATH (SDK is bundled, no runtime resolve)', async () => {
      const deps = createMockDeps({ execSync: vi.fn() });
      const service = new OpenCodeSdkAgentService(deps);
      expect(await service.isInstalled()).toBe(true);
    });

    it('offers the harness without the host CLI: a room runs the room image copy', async () => {
      const service = new OpenCodeSdkAgentService(
        createMockDeps({ execSync: missingHostOpencode() })
      );

      expect(await service.isInstalled()).toBe(true);
      await expect(Effect.runPromise(service.detectInstallationEffect())).resolves.toEqual({
        _tag: 'Installed',
      });
    });
  });

  describe('getVersion', () => {
    it('parses semantic version from opencode --version output', async () => {
      const deps = createMockDeps({
        execSync: vi.fn().mockReturnValue(Buffer.from('v1.14.22')),
      });
      const service = new OpenCodeSdkAgentService(deps);
      expect(await service.getVersion()).toEqual({ version: '1.14.22', major: 1 });
    });

    it('parses version without v prefix', async () => {
      const deps = createMockDeps({
        execSync: vi.fn().mockReturnValue(Buffer.from('1.0.3')),
      });
      const service = new OpenCodeSdkAgentService(deps);
      expect(await service.getVersion()).toEqual({ version: '1.0.3', major: 1 });
    });

    it('returns null when version cannot be parsed', async () => {
      const deps = createMockDeps({
        execSync: vi.fn().mockReturnValue(Buffer.from('unknown')),
      });
      const service = new OpenCodeSdkAgentService(deps);
      expect(await service.getVersion()).toBeNull();
    });
  });

  describe('listModels', () => {
    it('returns provider catalog when fetch succeeds', async () => {
      vi.spyOn(opencodeCatalog, 'fetchOpencodeProviderModelCatalog').mockResolvedValue([
        'opencode-go/gpt-5.6-luna[variant=max]',
      ]);
      const service = new OpenCodeSdkAgentService(createMockDeps());
      expect(await service.listModels()).toEqual(['opencode-go/gpt-5.6-luna[variant=max]']);
    });

    it('falls back to CLI when provider fetch is empty', async () => {
      vi.spyOn(opencodeCatalog, 'fetchOpencodeProviderModelCatalog').mockResolvedValue([]);
      const deps = createMockDeps({
        execSync: vi.fn().mockReturnValue(Buffer.from(`${TEST_MODEL_OPENCODE}\nopenai/gpt-4o\n`)),
      });
      const service = new OpenCodeSdkAgentService(deps);
      const models = await service.listModels();
      expect(models).toEqual([TEST_MODEL_OPENCODE, 'openai/gpt-4o']);
    });

    it('returns empty array and warns when CLI also fails', async () => {
      vi.spyOn(opencodeCatalog, 'fetchOpencodeProviderModelCatalog').mockResolvedValue([]);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const deps = createMockDeps({
        execSync: vi.fn(() => {
          throw new Error('failed');
        }),
      });
      const service = new OpenCodeSdkAgentService(deps);
      expect(await service.listModels()).toEqual([]);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(warnSpy.mock.calls[0][0] as string)).toEqual({
        event: 'list-models-error',
        harness: 'opencode-sdk',
        reason: 'failed',
        attempts: 3,
      });
      warnSpy.mockRestore();
    });

    it('does not start a catalog server when the host CLI is absent', async () => {
      const deps = createMockDeps({ execSync: missingHostOpencode() });
      const service = new OpenCodeSdkAgentService(deps);

      await expect(service.listModels()).resolves.toEqual([]);
      expect(deps.spawn).not.toHaveBeenCalled();
    });
  });

  describe('isAlive', () => {
    it('returns true when process is alive', () => {
      const deps = createMockDeps({ kill: vi.fn() });
      const service = new OpenCodeSdkAgentService(deps);
      expect(service.isAlive(1234)).toBe(true);
      expect(deps.kill).toHaveBeenCalledWith(1234, 0);
    });

    it('returns false when process is dead', () => {
      const deps = createMockDeps({
        kill: vi.fn(() => {
          throw new Error('ESRCH');
        }),
      });
      const service = new OpenCodeSdkAgentService(deps);
      expect(service.isAlive(1234)).toBe(false);
    });
  });

  describe('stop', () => {
    beforeEach(() => {
      vi.mocked(OpenCode.make).mockReset();
      vi.mocked(OpenCode.make).mockImplementation(
        () =>
          ({
            session: {
              create: sharedCreateFn,
              prompt: sharedPromptFn,
              interrupt: sharedInterruptFn,
            },
          }) as unknown as ReturnType<typeof OpenCode.make>
      );
      sharedInterruptFn.mockReset();
      sharedInterruptFn.mockImplementation(() => Promise.resolve());
    });

    it('sends SIGTERM to process group then returns when process exits', async () => {
      const kill = vi
        .fn()
        .mockImplementationOnce(() => {})
        .mockImplementationOnce(() => {
          throw new Error('ESRCH');
        });

      const deps = createMockDeps({ kill });
      const service = new OpenCodeSdkAgentService(deps);
      await service.stop(1234);

      expect(kill).toHaveBeenCalledWith(-1234, 'SIGTERM');
    });

    it('returns immediately if process is already dead', async () => {
      const kill = vi.fn().mockImplementationOnce(() => {
        throw new Error('ESRCH');
      });

      const deps = createMockDeps({ kill });
      const service = new OpenCodeSdkAgentService(deps);
      await service.stop(1234);

      expect(kill).toHaveBeenCalledWith(-1234, 'SIGTERM');
      expect(kill).toHaveBeenCalledTimes(1);
    });

    it('calls session.interrupt with the correct sessionId before SIGTERM', async () => {
      const store = new InMemorySessionMetadataStore();
      store.upsert({
        sessionId: 'sess-1',
        machineId: 'm1',
        chatroomId: 'c1',
        role: 'builder',
        agentName: 'build',
        pid: 4321,
        createdAt: new Date().toISOString(),
        baseUrl: 'http://127.0.0.1:5678',
      });

      const kill = vi
        .fn()
        .mockImplementationOnce(() => {})
        .mockImplementationOnce(() => {
          throw new Error('ESRCH');
        });
      const deps = createMockDeps({ kill, sessionMetadataStore: store });
      const service = new OpenCodeSdkAgentService(deps);

      const { interrupt } = stubSdkClientForStop();

      await service.stop(4321);

      expect(interrupt).toHaveBeenCalledTimes(1);
      expect(interrupt).toHaveBeenCalledWith({ sessionID: 'sess-1' });
      expect(kill).toHaveBeenCalledWith(-4321, 'SIGTERM');
      expect(interrupt.mock.invocationCallOrder[0]).toBeLessThan(kill.mock.invocationCallOrder[0]);
      expect(store.get('sess-1')).toBeUndefined();
    });

    it('proceeds with SIGTERM even if session.interrupt throws', async () => {
      const store = new InMemorySessionMetadataStore();
      store.upsert({
        sessionId: 'sess-1',
        machineId: 'm1',
        chatroomId: 'c1',
        role: 'builder',
        agentName: 'build',
        pid: 4321,
        createdAt: new Date().toISOString(),
        baseUrl: 'http://127.0.0.1:5678',
      });

      const kill = vi
        .fn()
        .mockImplementationOnce(() => {})
        .mockImplementationOnce(() => {
          throw new Error('ESRCH');
        });
      const deps = createMockDeps({ kill, sessionMetadataStore: store });
      const service = new OpenCodeSdkAgentService(deps);

      const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      stubSdkClientForStop({ interruptThrows: new Error('connection refused') });

      await expect(service.stop(4321)).resolves.toBeUndefined();
      expect(kill).toHaveBeenCalledWith(-4321, 'SIGTERM');
      expect(store.get('sess-1')).toBeUndefined();
      expect(consoleWarnSpy).toHaveBeenCalled();
      consoleWarnSpy.mockRestore();
    });

    it('startSessionEventForwarder handle includes armTurnEnd', async () => {
      const handle = realStartForwarder(
        {
          event: {
            subscribe: () => NEVER_STREAM(),
          },
        },
        {
          sessionId: 'test',
          role: 'builder',
        }
      );
      expect(typeof handle.armTurnEnd).toBe('function');
      handle.stop();
    });

    it('resumeTurn succeeds when stop() was not called (metadata preserved)', async () => {
      const sessionStore = new InMemorySessionMetadataStore();
      sessionStore.upsert({
        sessionId: 'sess-1',
        machineId: 'm1',
        chatroomId: 'c1',
        role: 'builder',
        agentName: 'build',
        pid: 4321,
        createdAt: new Date().toISOString(),
        baseUrl: 'http://127.0.0.1:5678',
        model: TEST_MODEL_OPENCODE,
      });
      const deps = createMockDeps({ sessionMetadataStore: sessionStore });
      stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);

      await service.resumeTurn(4321, 'resume prompt');

      expect(sharedPromptFn).toHaveBeenCalledWith(
        expect.objectContaining({ sessionID: 'sess-1', text: 'resume prompt' })
      );
      expect(sessionStore.get('sess-1')).toBeDefined();
    });

    it('resumeTurn returns without throwing when metadata was removed', async () => {
      const sessionStore = new InMemorySessionMetadataStore();
      sessionStore.upsert({
        sessionId: 'sess-1',
        machineId: 'm1',
        chatroomId: 'c1',
        role: 'builder',
        agentName: 'build',
        pid: 4321,
        createdAt: new Date().toISOString(),
        baseUrl: 'http://127.0.0.1:5678',
      });
      const deps = createMockDeps({ sessionMetadataStore: sessionStore });
      stubSdkClient();
      sharedPromptFn.mockClear();
      const service = new OpenCodeSdkAgentService(deps);

      sessionStore.remove('sess-1');

      await expect(service.resumeTurn(4321, 'prompt')).resolves.toBeUndefined();
      expect(sharedPromptFn).not.toHaveBeenCalled();
    });

    it('resumeTurn falls back to fresh session when prompt fails', async () => {
      const sessionStore = new InMemorySessionMetadataStore();
      const child = makeFakeChild(4321);
      const deps = createMockDeps({
        spawn: vi.fn().mockReturnValue(child),
        sessionMetadataStore: sessionStore,
      });
      // Restore the full client (the stop block installs a minimal one).
      stubFullClient();
      stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(spawnOptions());
      child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));
      const result = await spawnPromise;

      sharedPromptFn.mockRejectedValueOnce(new Error('session not found')).mockResolvedValue({});
      sharedCreateFn.mockResolvedValue({ id: 'sess-2' });

      await expect(service.resumeTurn(result.pid, 'resume prompt')).resolves.toBeUndefined();

      expect(sharedCreateFn).toHaveBeenCalled();
      expect(sessionStore.get('sess-2')).toBeDefined();
      expect(sessionStore.get('sess-1')).toBeUndefined();
      expect(sharedPromptFn).toHaveBeenCalledTimes(3);
    });

    it('resume fallback session.create passes location.directory from the spawn workingDir', async () => {
      const sessionStore = new InMemorySessionMetadataStore();
      const child = makeFakeChild(4321);
      const deps = createMockDeps({
        spawn: vi.fn().mockReturnValue(child),
        sessionMetadataStore: sessionStore,
      });
      stubFullClient();
      stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn({ ...spawnOptions(), workingDir: '/tmp/workspace' });
      child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));
      const result = await spawnPromise;
      expect(sessionStore.get('sess-1')?.workingDir).toBe('/tmp/workspace');

      sharedCreateFn.mockClear();
      sharedPromptFn.mockRejectedValueOnce(new Error('session not found')).mockResolvedValue({});
      sharedCreateFn.mockResolvedValue({ id: 'sess-2' });

      await service.resumeTurn(result.pid, 'resume prompt');

      expect(sharedCreateFn).toHaveBeenCalledTimes(1);
      expect(sharedCreateFn.mock.calls[0][0].location).toEqual({ directory: '/tmp/workspace' });
    });

    it('proceeds with SIGTERM when no session metadata exists for the pid', async () => {
      const kill = vi
        .fn()
        .mockImplementationOnce(() => {})
        .mockImplementationOnce(() => {
          throw new Error('ESRCH');
        });
      const deps = createMockDeps({ kill });
      const service = new OpenCodeSdkAgentService(deps);

      await service.stop(9999);

      expect(vi.mocked(OpenCode.make)).not.toHaveBeenCalled();
      expect(kill).toHaveBeenCalledWith(-9999, 'SIGTERM');
    });
  });

  describe('spawn lifecycle', () => {
    it('still requires the host opencode CLI for a main-room run', async () => {
      const deps = createMockDeps({
        execSync: missingHostOpencode(),
        spawn: vi.fn(),
        breakoutTargets: { resolve: async () => null },
      });
      const service = new OpenCodeSdkAgentService(deps);

      await expect(service.spawn(spawnOptions())).rejects.toThrow(/not on this machine's PATH/);
      expect(deps.spawn).not.toHaveBeenCalled();
    });

    beforeEach(() => {
      vi.mocked(OpenCode.make).mockReset();
    });

    it('happy path: spawns serve, parses URL, creates session, sends prompt with built-in agent', async () => {
      const child = makeFakeChild(4321);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const sdk = stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(
        spawnOptions({ model: TEST_MODEL_OPENCODE, systemPrompt: 'sys', prompt: 'hello' })
      );
      child.stdout.emit(
        'data',
        Buffer.from('opencode server listening on http://127.0.0.1:5678\n')
      );

      const result = await spawnPromise;

      expect(result.pid).toBe(4321);
      expect(deps.spawn).toHaveBeenCalledWith(
        'opencode',
        ['serve', '--print-logs', '--log-level', 'warn'],
        expect.objectContaining({ cwd: '/tmp/test', detached: true })
      );

      expect(sdk.create).toHaveBeenCalledTimes(1);
      const createCall = sdk.create.mock.calls[0][0];
      expect(createCall.agent).toBe('build');
      expect(createCall.model).toEqual({ providerID: 'opencode', id: 'big-pickle' });
      expect(createCall.location).toEqual({ directory: '/tmp/test' });
      expect(createCall.permissions).toEqual([
        { action: 'subagent', resource: '*', effect: 'deny' },
        { action: 'question', resource: '*', effect: 'deny' },
        { action: 'external_directory', resource: '*', effect: 'deny' },
      ]);

      expect(sdk.prompt).toHaveBeenCalledTimes(1);
      expect(sdk.prompt).toHaveBeenCalledWith({ sessionID: 'sess-1', text: 'hello' });
      expect(sdk.instructionPut).toHaveBeenCalledWith({
        sessionID: 'sess-1',
        key: 'chatroom-role',
        value: 'sys',
      });
    });

    it('deferInitialTurn skips prompt on spawn and delivers system on resume', async () => {
      const child = makeFakeChild(4321);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const sdk = stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn({
        ...spawnOptions({ systemPrompt: 'sys', prompt: 'bootstrap' }),
        deferInitialTurn: true,
      });
      child.stdout.emit(
        'data',
        Buffer.from('opencode server listening on http://127.0.0.1:5678\n')
      );

      const result = await spawnPromise;
      expect(result.pid).toBe(4321);
      expect(sdk.create).toHaveBeenCalledTimes(1);
      expect(sdk.prompt).not.toHaveBeenCalled();
      expect(sdk.instructionPut).not.toHaveBeenCalled();

      await service.resumeTurn(result.pid, 'injected task');
      expect(sdk.instructionPut).toHaveBeenCalledWith({
        sessionID: 'sess-1',
        key: 'chatroom-role',
        value: 'sys',
      });
      expect(sdk.prompt).toHaveBeenCalledTimes(1);
      expect(sdk.prompt).toHaveBeenCalledWith({ sessionID: 'sess-1', text: 'injected task' });

      void service.stop(result.pid);
    });

    it('always selects the build agent regardless of role (role context lives in the instruction entry)', async () => {
      const child = makeFakeChild(4321);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const sdk = stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(
        spawnOptions({ prompt: 'hello', systemPrompt: 'plan only' }, { role: 'planner' })
      );
      child.stdout.emit(
        'data',
        Buffer.from('opencode server listening on http://127.0.0.1:5678\n')
      );
      await spawnPromise;

      expect(sdk.create.mock.calls[0][0].agent).toBe('build');
    });

    it('omits the instruction entry when chatroom systemPrompt is empty', async () => {
      const child = makeFakeChild(4321);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const sdk = stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(spawnOptions({ prompt: 'hello', systemPrompt: '' }));
      child.stdout.emit(
        'data',
        Buffer.from('opencode server listening on http://127.0.0.1:5678\n')
      );
      await spawnPromise;

      expect(sdk.instructionPut).not.toHaveBeenCalled();
    });

    it('omits the instruction entry when chatroom systemPrompt is whitespace only', async () => {
      const child = makeFakeChild(4321);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const sdk = stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(
        spawnOptions({ prompt: 'hello', systemPrompt: '   \n\t  ' })
      );
      child.stdout.emit(
        'data',
        Buffer.from('opencode server listening on http://127.0.0.1:5678\n')
      );
      await spawnPromise;

      expect(sdk.instructionPut).not.toHaveBeenCalled();
    });

    it('falls back to the first primary agent when build is absent', async () => {
      const child = makeFakeChild(4321);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const sdk = stubSdkClient();
      sharedAgentListFn.mockImplementation(() =>
        Promise.resolve({ data: [makeAgent('general', 'primary', 'G')] })
      );
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(spawnOptions({ prompt: 'hello', systemPrompt: 'sys' }));
      child.stdout.emit(
        'data',
        Buffer.from('opencode server listening on http://127.0.0.1:5678\n')
      );
      await spawnPromise;

      expect(sdk.create.mock.calls[0][0].agent).toBe('general');
      expect(sdk.instructionPut).toHaveBeenCalledWith({
        sessionID: 'sess-1',
        key: 'chatroom-role',
        value: 'sys',
      });
    });

    it('filters out subagents and uses the first primary', async () => {
      const child = makeFakeChild(4321);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const sdk = stubSdkClient();
      sharedAgentListFn.mockImplementation(() =>
        Promise.resolve({
          data: [makeAgent('sub', 'subagent', 'X'), makeAgent('general', 'primary', 'G')],
        })
      );
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(spawnOptions());
      child.stdout.emit(
        'data',
        Buffer.from('opencode server listening on http://127.0.0.1:5678\n')
      );
      await spawnPromise;

      expect(sdk.create.mock.calls[0][0].agent).toBe('general');
    });

    it('rejects spawn and writes role-prefixed spawn-error when agent list is empty', async () => {
      const child = makeFakeChild(4321);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      stubSdkClient();
      sharedAgentListFn.mockImplementation(() => Promise.resolve({ data: [] }));
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(spawnOptions({}, { role: 'planner' }));
      child.stdout.emit(
        'data',
        Buffer.from('opencode server listening on http://127.0.0.1:5678\n')
      );

      await expect(spawnPromise).rejects.toThrow(/No usable opencode agent available/);
      expect(child.kill).toHaveBeenCalled();
      expect(stderrWriteSpy).toHaveBeenCalledWith(
        expect.stringMatching(/role:planner spawn-error\] No usable opencode agent available/)
      );
    });

    it('rejects spawn and writes role-prefixed spawn-error when agent.list times out', async () => {
      vi.useFakeTimers();
      try {
        const child = makeFakeChild(4321);
        const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
        stubSdkClient();
        sharedAgentListFn.mockImplementation(() => new Promise(() => {}));
        const service = new OpenCodeSdkAgentService(deps);

        const spawnPromise = service.spawn(spawnOptions({}, { role: 'planner' }));
        child.stdout.emit(
          'data',
          Buffer.from('opencode server listening on http://127.0.0.1:5678\n')
        );
        const settled = spawnPromise.catch((e) => e);
        await vi.advanceTimersByTimeAsync(11_000); // past 10s timeout

        const err = await settled;
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toMatch(/agent\.list.*timed out/i);
        expect(child.kill).toHaveBeenCalled();
        expect(stderrWriteSpy).toHaveBeenCalledWith(
          expect.stringMatching(/role:planner spawn-error\] agent\.list.*timed out/)
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('rejects with timeout error when serve never prints a URL, and kills the child', async () => {
      vi.useFakeTimers();
      try {
        const child = makeFakeChild(4321);
        const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
        stubSdkClient();
        const service = new OpenCodeSdkAgentService(deps);

        const spawnPromise = service.spawn(spawnOptions());
        const settled = spawnPromise.catch((e) => e);
        await vi.advanceTimersByTimeAsync(11_000);

        const err = await settled;
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toMatch(
          /did not print a listening URL|opencode server listening/
        );
        expect(child.kill).toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('rejects immediately when serve exits during URL parse (not at 10s timeout)', async () => {
      vi.useFakeTimers();
      try {
        const child = makeFakeChild(4321);
        const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
        stubSdkClient();
        const service = new OpenCodeSdkAgentService(deps);

        const spawnPromise = service.spawn(spawnOptions());
        const settled = spawnPromise.catch((e) => e);
        child.emit('exit', 1, null);
        await vi.advanceTimersByTimeAsync(100);

        const err = await settled;
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toMatch(/exited unexpectedly/);
        expect((err as Error).message).toMatch(/code=1/);
      } finally {
        vi.useRealTimers();
      }
    });

    it('ignores unrelated URLs in serve output and uses the correct listening line', async () => {
      const child = makeFakeChild(4321);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(spawnOptions());
      child.stdout.emit(
        'data',
        Buffer.from('upgrade available at https://opencode.ai/releases/v1.0\n')
      );
      child.stdout.emit(
        'data',
        Buffer.from('opencode server listening on http://127.0.0.1:5678\n')
      );
      await spawnPromise;

      expect(vi.mocked(OpenCode.make)).toHaveBeenCalledWith(
        expect.objectContaining({ baseUrl: 'http://127.0.0.1:5678' })
      );
    });

    it('strips trailing punctuation (period) from captured URL', async () => {
      const child = makeFakeChild(4321);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(spawnOptions());
      child.stdout.emit(
        'data',
        Buffer.from('opencode server listening on http://127.0.0.1:5678.\n')
      );
      await spawnPromise;

      expect(vi.mocked(OpenCode.make)).toHaveBeenCalledWith(
        expect.objectContaining({ baseUrl: 'http://127.0.0.1:5678' })
      );
    });

    it('kills the serve child and writes role-prefixed spawn-error when prompt rejects', async () => {
      const child = makeFakeChild(4321);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      stubSdkClient({ promptThrows: new Error('provider auth failed') });
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(spawnOptions());
      child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));

      await expect(spawnPromise).rejects.toThrow(/provider auth failed/);
      expect(child.kill).toHaveBeenCalled();
      expect(stderrWriteSpy).toHaveBeenCalledWith(
        expect.stringMatching(/role:[a-z]+ spawn-error\] provider auth failed/)
      );
    });

    it('kills the serve child when session.create times out', async () => {
      vi.useFakeTimers();
      try {
        const child = makeFakeChild(4321);
        const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
        const sdk = stubSdkClient();
        sdk.create.mockImplementation(() => new Promise(() => {}));
        const service = new OpenCodeSdkAgentService(deps);

        const spawnPromise = service.spawn(spawnOptions());
        child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));
        const settled = spawnPromise.catch((e) => e);
        await vi.advanceTimersByTimeAsync(31_000);

        const err = await settled;
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toMatch(/session\.create.*timed out/i);
        expect(child.kill).toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('kills the serve child when prompt times out', async () => {
      vi.useFakeTimers();
      try {
        const child = makeFakeChild(4321);
        const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
        const sdk = stubSdkClient();
        sdk.prompt.mockImplementation(() => new Promise(() => {}));
        const service = new OpenCodeSdkAgentService(deps);

        const spawnPromise = service.spawn(spawnOptions());
        child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));
        const settled = spawnPromise.catch((e) => e);
        await vi.advanceTimersByTimeAsync(61_000);

        const err = await settled;
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toMatch(/session\.prompt.*timed out/i);
        expect(child.kill).toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('rejects and kills the child when session.create returns no id', async () => {
      const child = makeFakeChild(4321);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      stubSdkClient({ sessionCreateResult: { id: undefined } });
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(spawnOptions());
      child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));

      await expect(spawnPromise).rejects.toThrow(/Failed to create session/);
      expect(child.kill).toHaveBeenCalled();
    });

    it('onExit forwards code/signal/context when the serve child exits', async () => {
      const child = makeFakeChild(4321);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(spawnOptions());
      child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));
      const result = await spawnPromise;

      const onExit = vi.fn();
      result.onExit(onExit);
      child.emit('exit', 0, null);

      expect(onExit).toHaveBeenCalledTimes(1);
      expect(onExit).toHaveBeenCalledWith({ code: 0, signal: null, context: SPAWN_CONTEXT });
    });

    it('onOutput fires for each stdout/stderr chunk after spawn settles', async () => {
      const child = makeFakeChild(4321);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(spawnOptions());
      child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));
      const result = await spawnPromise;

      const onOutput = vi.fn();
      result.onOutput(onOutput);
      child.stdout.emit('data', Buffer.from('chunk-1'));
      child.stderr.emit('data', Buffer.from('chunk-2'));

      expect(onOutput).toHaveBeenCalledTimes(2);
    });

    it('returns activityEmitter with transport and progress signals from session events', async () => {
      let releaseEvent: (() => void) | undefined;
      const eventGate = new Promise<void>((resolve) => {
        releaseEvent = resolve;
      });

      async function* gatedStream(): AsyncGenerator<unknown> {
        await eventGate;
        yield {
          type: 'session.text.delta',
          data: { sessionID: 'sess-1', assistantMessageID: 'm1', ordinal: 0, delta: 'typed hello' },
        };
        await new Promise(() => {});
      }

      const child = makeFakeChild(4321);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      stubSdkClient({ subscribeStream: gatedStream() });
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(spawnOptions());
      child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));
      const result = await spawnPromise;

      expect(result.activityEmitter).toBeDefined();
      const signals: HarnessActivitySignal[] = [];
      result.activityEmitter!.onActivity((signal) => signals.push(signal));

      releaseEvent!();
      await vi.waitFor(() =>
        expect(signals.some((s) => s.source === 'opencode.session.text.delta')).toBe(true)
      );

      expect(signals.some((s) => s.kind === 'transport')).toBe(true);
      expect(signals.some((s) => s.kind === 'progress')).toBe(true);
    });

    it('process stdout/stderr emits transport on activityEmitter without progress', async () => {
      const child = makeFakeChild(4321);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(spawnOptions());
      child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));
      const result = await spawnPromise;

      const signals: HarnessActivitySignal[] = [];
      result.activityEmitter!.onActivity((signal) => signals.push(signal));

      child.stdout.emit('data', Buffer.from('chunk-1'));
      child.stderr.emit('data', Buffer.from('chunk-2'));

      await vi.waitFor(() =>
        expect(signals.some((s) => s.source === 'opencode.process.stdout')).toBe(true)
      );
      expect(signals.some((s) => s.source === 'opencode.process.stderr')).toBe(true);
      expect(signals.every((s) => s.kind === 'transport')).toBe(true);
    });

    it('resumeTurn fallback reuses the same activityEmitter across fresh session', async () => {
      const child = makeFakeChild(4321);
      const deps = createMockDeps({
        spawn: vi.fn().mockReturnValue(child),
        sessionMetadataStore: new InMemorySessionMetadataStore(),
      });
      stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(spawnOptions());
      child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));
      const result = await spawnPromise;
      const originalEmitter = result.activityEmitter;

      sharedPromptFn.mockClear();
      sharedPromptFn.mockRejectedValueOnce(new Error('session not found')).mockResolvedValue({});
      sharedCreateFn.mockResolvedValue({ id: 'sess-2' });

      await service.resumeTurn(result.pid, 'resume prompt');

      expect(originalEmitter).toBe(result.activityEmitter);
    });

    it('forwards model slug with a single slash as {providerID, id}', async () => {
      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const sdk = stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(spawnOptions({ model: 'github-copilot/gpt-4o' }));
      child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));
      await spawnPromise;

      expect(sdk.create.mock.calls[0][0].model).toEqual({
        providerID: 'github-copilot',
        id: 'gpt-4o',
      });
    });

    it('forwards model slug with a multi-segment modelID (split on first slash only)', async () => {
      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const sdk = stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(
        spawnOptions({ model: `${TEST_MODEL_OPENCODE}/thinking` })
      );
      child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));
      await spawnPromise;

      expect(sdk.create.mock.calls[0][0].model).toEqual({
        providerID: 'opencode',
        id: 'big-pickle/thinking',
      });
    });

    it('throws when no model is provided', async () => {
      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const service = new OpenCodeSdkAgentService(deps);

      await expect(
        service.spawn(spawnOptions({ model: undefined as unknown as string }))
      ).rejects.toThrow('Harness model is required');
    });

    it('omits the model field when the slug has no provider prefix (malformed input)', async () => {
      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const sdk = stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(spawnOptions({ model: 'no-slash-here' }));
      child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));
      await spawnPromise;

      expect(sdk.create.mock.calls[0][0].model).toBeUndefined();
    });

    it('forwards variant from bracket model string', async () => {
      const child = makeFakeChild();
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const sdk = stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(
        spawnOptions({ model: 'opencode-go/gpt-5.6-luna[variant=max]' })
      );
      child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));
      await spawnPromise;

      expect(sdk.create.mock.calls[0][0].model).toEqual({
        providerID: 'opencode-go',
        id: 'gpt-5.6-luna',
        variant: 'max',
      });
    });

    it('routes non-INFO child stderr to onLogLine and filters INFO lines', async () => {
      const child = makeFakeChild(4321);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);
      const logLines: string[] = [];

      const spawnPromise = service.spawn(spawnOptions());
      child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));
      const result = await spawnPromise;
      result.onLogLine?.((line) => logLines.push(line));

      child.stdout.emit(
        'data',
        Buffer.from('INFO  2026-04-25T04:13:56 service=bus type=file.watcher.updated publishing\n')
      );
      child.stderr.emit(
        'data',
        Buffer.from('WARN  2026-04-25T04:13:57 service=foo something interesting\n')
      );

      expect(logLines.some((line) => line.includes('file.watcher.updated'))).toBe(false);
      expect(logLines.some((line) => line.includes('something interesting'))).toBe(true);
    });

    it('drops the known OpenCode Console config-probe warning and forwards other warnings', async () => {
      const child = makeFakeChild(4322);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);
      const logLines: string[] = [];

      const spawnPromise = service.spawn(spawnOptions());
      child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));
      const result = await spawnPromise;
      result.onLogLine?.((line) => logLines.push(line));

      child.stderr.emit(
        'data',
        Buffer.from(
          'WARN  failed to load OpenCode provider config cause="HttpClientError: StatusCode: non 2xx status code (401 GET https://opencode.ai/console/api/v2/config)"\n'
        )
      );
      child.stderr.emit(
        'data',
        Buffer.from(
          'WARN  2026-11-04T19:42:42 service=provider failed to load model opencode-go/gpt-5.6-luna\n'
        )
      );
      child.stderr.emit(
        'data',
        Buffer.from('WARN  2026-11-04T19:42:43 service=foo something interesting\n')
      );

      expect(
        logLines.some((line) => line.includes('failed to load OpenCode provider config'))
      ).toBe(false);
      expect(
        logLines.some((line) => line.includes('failed to load model opencode-go/gpt-5.6-luna'))
      ).toBe(true);
      expect(logLines.some((line) => line.includes('something interesting'))).toBe(true);
    });
  });

  describe('system prompt and delivery observation', () => {
    beforeEach(() => {
      vi.mocked(OpenCode.make).mockReset();
    });

    it('observes the dedicated system instruction and the accepted deferred turn', async () => {
      const child = makeFakeChild(4321);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const sdk = stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);
      const onSystemPromptObserved = vi.fn();
      const onDeliveryObserved = vi.fn();

      const spawnPromise = service.spawn({
        ...spawnOptions({ systemPrompt: 'SYS-BYTES', prompt: 'bootstrap' }),
        deferInitialTurn: true,
        onSystemPromptObserved,
      });
      child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));
      const result = await spawnPromise;

      expect(onSystemPromptObserved).not.toHaveBeenCalled();

      await service.resumeTurn(result.pid, 'TASK-BYTES', onDeliveryObserved);

      expect(onSystemPromptObserved).toHaveBeenCalledTimes(1);
      expect(onSystemPromptObserved).toHaveBeenCalledWith({
        observedAt: expect.any(Number),
        body: { kind: 'dedicated_system', text: 'SYS-BYTES' },
      });
      expect(onSystemPromptObserved.mock.calls[0]![0].body.text).toBe(
        sdk.instructionPut.mock.calls[0]![0].value
      );

      expect(onDeliveryObserved).toHaveBeenCalledTimes(1);
      expect(onDeliveryObserved).toHaveBeenCalledWith({
        text: 'TASK-BYTES',
        observedAt: expect.any(Number),
      });
      expect(onDeliveryObserved.mock.calls[0]![0].text).toBe(sdk.prompt.mock.calls[0]![0].text);
      expect(onSystemPromptObserved.mock.invocationCallOrder[0]).toBeLessThan(
        onDeliveryObserved.mock.invocationCallOrder[0]!
      );

      void service.stop(result.pid);
    });

    it('resets to an explicit none on the fresh-session fallback and reports the fallback delivery', async () => {
      const child = makeFakeChild(4321);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      const sdk = stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);
      const onSystemPromptObserved = vi.fn();
      const onDeliveryObserved = vi.fn();

      const spawnPromise = service.spawn({
        ...spawnOptions({ systemPrompt: 'SYS-BYTES', prompt: 'bootstrap' }),
        deferInitialTurn: true,
        onSystemPromptObserved,
      });
      child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));
      const result = await spawnPromise;

      sharedPromptFn.mockRejectedValueOnce(new Error('session not found')).mockResolvedValue({});
      sharedCreateFn.mockResolvedValue({ id: 'sess-2' });

      await service.resumeTurn(result.pid, 'FALLBACK-TASK', onDeliveryObserved);

      expect(onSystemPromptObserved.mock.calls.map((call) => call[0].body)).toEqual([
        { kind: 'dedicated_system', text: 'SYS-BYTES' },
        { kind: 'none' },
      ]);
      expect(onDeliveryObserved).toHaveBeenCalledTimes(1);
      expect(onDeliveryObserved).toHaveBeenCalledWith({
        text: 'FALLBACK-TASK',
        observedAt: expect.any(Number),
      });
      expect(onDeliveryObserved.mock.calls[0]![0].text).toBe(sdk.prompt.mock.calls.at(-1)![0].text);
    });

    it('supplies no evidence when resumeTurn has no session metadata', async () => {
      const sessionStore = new InMemorySessionMetadataStore();
      const child = makeFakeChild(4321);
      const deps = createMockDeps({
        spawn: vi.fn().mockReturnValue(child),
        sessionMetadataStore: sessionStore,
      });
      stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);
      const onSystemPromptObserved = vi.fn();
      const onDeliveryObserved = vi.fn();

      const spawnPromise = service.spawn({
        ...spawnOptions({ systemPrompt: 'SYS-BYTES', prompt: 'bootstrap' }),
        deferInitialTurn: true,
        onSystemPromptObserved,
      });
      child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));
      const result = await spawnPromise;

      sessionStore.remove('sess-1');

      await service.resumeTurn(result.pid, 'TASK-BYTES', onDeliveryObserved);

      expect(onSystemPromptObserved).not.toHaveBeenCalled();
      expect(onDeliveryObserved).not.toHaveBeenCalled();
    });

    it('keeps the captured task text out of the opencode session metadata', async () => {
      const sessionStore = new InMemorySessionMetadataStore();
      const child = makeFakeChild(4321);
      const deps = createMockDeps({
        spawn: vi.fn().mockReturnValue(child),
        sessionMetadataStore: sessionStore,
      });
      stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn({
        ...spawnOptions({ systemPrompt: 'SYS-BYTES', prompt: 'bootstrap' }),
        deferInitialTurn: true,
        onSystemPromptObserved: vi.fn(),
      });
      child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));
      const result = await spawnPromise;

      await service.resumeTurn(result.pid, 'TASK-BYTES', vi.fn());

      expect(JSON.stringify(sessionStore.get('sess-1'))).not.toContain('TASK-BYTES');
    });
  });

  describe('session event forwarder', () => {
    it('C-E1: spawn happy path calls event.subscribe once after session.create', async () => {
      const child = makeFakeChild(9001);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      stubSdkClient();
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(spawnOptions());
      child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));
      await spawnPromise;

      expect(sharedEventSubscribeFn).toHaveBeenCalledTimes(1);
      expect(sharedCreateFn.mock.invocationCallOrder[0]).toBeLessThan(
        sharedEventSubscribeFn.mock.invocationCallOrder[0]
      );
    });

    it('C-E2: stop(pid) clears forwarders map after stopping the stream', async () => {
      const child = makeFakeChild(9002);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      stubSdkClient({
        subscribeStream: (async function* () {
          yield { type: 'session.status', data: { sessionID: 'sess-1', status: { type: 'busy' } } };
          await new Promise(() => {});
        })(),
      });
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(spawnOptions());
      child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));
      const result = await spawnPromise;

      await service.stop(result.pid);

      expect(sharedInterruptFn).toHaveBeenCalled();
    }, 10000);

    it('C-E3: session.create rejection path never starts the forwarder', async () => {
      const child = makeFakeChild(9003);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      stubSdkClient({ sessionCreateThrows: new Error('create failed') });
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(spawnOptions());
      child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));

      await expect(spawnPromise).rejects.toThrow('create failed');
      expect(sharedEventSubscribeFn).not.toHaveBeenCalled();
    });

    it('C-E4: prompt rejection stops the forwarder before rethrowing', async () => {
      const child = makeFakeChild(9004);
      const deps = createMockDeps({ spawn: vi.fn().mockReturnValue(child) });
      stubSdkClient({
        promptThrows: new Error('prompt failed'),
        subscribeStream: (async function* () {
          yield { type: 'session.status', data: { sessionID: 'sess-1', status: { type: 'busy' } } };
          await new Promise(() => {});
        })(),
      });
      const service = new OpenCodeSdkAgentService(deps);

      const spawnPromise = service.spawn(spawnOptions());
      child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:1\n'));

      await expect(spawnPromise).rejects.toThrow('prompt failed');
      expect(sharedEventSubscribeFn).toHaveBeenCalledTimes(1);
    });
  });
});

describe('breakout room targets', () => {
  const ROOM_WORKSPACE = '/home/u/.chatroom/breakout/rooms/c1/workspace';
  const PUBLISHED_PORT = 54321;
  const OPENCODE_ROOM_SECRET = 'sk-oc-room';
  const ANTHROPIC_SECRET = 'sk-ant-oat-room';
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

  function roomTarget(overrides: Partial<BreakoutExecTarget> = {}): BreakoutExecTarget {
    return {
      chatroomId: 'c1',
      containerName: 'chatroom-breakout-c1',
      hostWorkspaceDir: ROOM_WORKSPACE,
      ensureRunning: vi.fn(async () => undefined),
      credentials: {
        opencode: { kind: 'api_key', secret: OPENCODE_ROOM_SECRET, updatedAt: 1 },
      },
      breakoutSessionId: 'session-1',
      containerConvexUrl: null,
      gatewayUrl: 'http://host.docker.internal:41000',
      opencodeHostPort: vi.fn(async () => PUBLISHED_PORT),
      ...overrides,
    };
  }

  const CONTAINER_LISTENING_LINE =
    'server listening on http://0.0.0.0:4096\nserver password room-pw\n';

  /** Spawns into the room and answers the serve startup as the container would. */
  async function spawnIntoRoom(
    docker: FakeDockerCli,
    target: BreakoutExecTarget,
    deps: Partial<OpenCodeSdkAgentServiceDeps> = {}
  ) {
    const store = new InMemorySessionMetadataStore();
    const hostSpawn = vi.fn();
    const service = new OpenCodeSdkAgentService(
      createMockDeps({
        spawn: hostSpawn,
        sessionMetadataStore: store,
        breakoutTargets: { resolve: async () => target },
        breakoutDocker: docker,
        ...deps,
      })
    );
    const spawnPromise = service.spawn({ ...spawnOptions(), workingDir: ROOM_WORKSPACE });
    await vi.waitFor(() => expect(docker.children).toHaveLength(1));
    docker.children[0]!.stdout.emit('data', Buffer.from(CONTAINER_LISTENING_LINE));
    return { service, store, hostSpawn, result: await spawnPromise };
  }

  beforeEach(() => {
    stubFullClient();
    stubSdkClient();
  });

  afterEach(() => {
    installBreakoutExecTargets(null);
  });

  it('keeps the host spawn path when the resolver returns null', async () => {
    const child = makeFakeChild(4321);
    const resolve = vi.fn(async () => null);
    const docker = createFakeDockerCli({ binaryPath: null });
    const store = new InMemorySessionMetadataStore();
    const deps = createMockDeps({
      spawn: vi.fn().mockReturnValue(child),
      sessionMetadataStore: store,
      breakoutTargets: { resolve },
      breakoutDocker: docker,
    });
    const service = new OpenCodeSdkAgentService(deps);

    const spawnPromise = service.spawn(spawnOptions());
    // A configured resolver is consulted before the serve starts, so wait for the spawn first.
    await vi.waitFor(() => expect(deps.spawn).toHaveBeenCalled());
    child.stdout.emit('data', Buffer.from('opencode server listening on http://127.0.0.1:5678\n'));
    await spawnPromise;

    expect(resolve).toHaveBeenCalledWith('c1', '/tmp/test');
    expect(deps.spawn).toHaveBeenCalledWith(
      'opencode',
      ['serve', '--print-logs', '--log-level', 'warn'],
      expect.objectContaining({ cwd: '/tmp/test', detached: true })
    );
    expect(docker.spawns).toEqual([]);
    expect(vi.mocked(OpenCode.make)).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'http://127.0.0.1:5678' })
    );
    expect(sharedAgentListFn).toHaveBeenCalledWith({ location: { directory: '/tmp/test' } });
    expect(sharedCreateFn).toHaveBeenCalledWith(
      expect.objectContaining({ location: { directory: '/tmp/test' } })
    );
    expect(store.get('sess-1')).toMatchObject({ workingDir: '/tmp/test' });
    expect(store.get('sess-1')?.clientDirectory).toBeUndefined();
  });

  it('runs opencode serve in the container with only the opencode credential', async () => {
    const target = roomTarget({
      credentials: {
        opencode: { kind: 'api_key', secret: OPENCODE_ROOM_SECRET, updatedAt: 1 },
        anthropic: { kind: 'oauth_token', secret: ANTHROPIC_SECRET, updatedAt: 1 },
      },
    });
    const docker = createFakeDockerCli({ binaryPath: null });
    const { result, hostSpawn } = await spawnIntoRoom(docker, target);
    expect(result.pid).toBe(4242);

    expect(docker.spawns).toHaveLength(1);
    const args = docker.spawns[0]!.args;
    expect(args.slice(0, 5)).toEqual(['exec', '-i', '-w', '/workspace', '-e']);
    const tail = args.slice(args.indexOf('chatroom-breakout-c1'));
    expect(tail).toEqual([
      'chatroom-breakout-c1',
      '/usr/local/bin/chatroom-exec',
      expect.stringMatching(UUID),
      '--',
      'opencode',
      'serve',
      '--print-logs',
      '--log-level',
      'warn',
      '--hostname',
      '0.0.0.0',
      '--port',
      '4096',
    ]);

    // The secret travels only in the docker client env; argv carries the name.
    expect(docker.spawns[0]!.env!.OPENCODE_API_KEY).toBe(OPENCODE_ROOM_SECRET);
    expect(args).toContain('OPENCODE_API_KEY');
    expect(args.some((arg) => arg.startsWith('OPENCODE_API_KEY='))).toBe(false);
    expect(args).not.toContain('ANTHROPIC_API_KEY');
    expect(args).not.toContain('CLAUDE_CODE_OAUTH_TOKEN');
    expect(args.some((arg) => arg.includes(OPENCODE_ROOM_SECRET))).toBe(false);
    expect(args.some((arg) => arg.includes(ANTHROPIC_SECRET))).toBe(false);
    expect(hostSpawn).not.toHaveBeenCalled();
  });

  it('rewrites the base URL to the published loopback port and addresses /workspace', async () => {
    const target = roomTarget();
    const docker = createFakeDockerCli({ binaryPath: null });
    const { store } = await spawnIntoRoom(docker, target);

    expect(vi.mocked(OpenCode.make)).toHaveBeenCalledWith({
      baseUrl: 'http://127.0.0.1:54321',
      headers: { authorization: 'Basic b3BlbmNvZGU6cm9vbS1wdw==' },
    });
    expect(sharedLocationGetFn).toHaveBeenCalledWith({ location: { directory: '/workspace' } });
    expect(sharedAgentListFn).toHaveBeenCalledWith({ location: { directory: '/workspace' } });
    expect(sharedCreateFn.mock.calls[0]![0].location).toEqual({ directory: '/workspace' });
    expect(store.get('sess-1')).toMatchObject({
      workingDir: ROOM_WORKSPACE,
      clientDirectory: '/workspace',
      baseUrl: 'http://127.0.0.1:54321',
    });
  });

  it('refuses before provisioning when the room has no opencode credential', async () => {
    const target = roomTarget({ credentials: {} });
    const docker = createFakeDockerCli({ binaryPath: null });
    const service = new OpenCodeSdkAgentService(
      createMockDeps({
        spawn: vi.fn(),
        breakoutTargets: { resolve: async () => target },
        breakoutDocker: docker,
      })
    );

    await expect(
      service.spawn({ ...spawnOptions(), workingDir: ROOM_WORKSPACE })
    ).rejects.toMatchObject({ code: 'BREAKOUT_HARNESS_CREDENTIAL_MISSING' });
    expect(target.ensureRunning).not.toHaveBeenCalled();
    expect(docker.calls).toEqual([]);
    expect(docker.spawns).toEqual([]);
  });

  it('refuses a container created before container harnesses, with the retire message', async () => {
    const target = roomTarget();
    const docker = createFakeDockerCli({
      binaryPath: null,
      respond: (args) =>
        args.some((arg) => arg.startsWith('test -x')) ? { exitCode: 1 } : undefined,
    });
    const service = new OpenCodeSdkAgentService(
      createMockDeps({
        spawn: vi.fn(),
        breakoutTargets: { resolve: async () => target },
        breakoutDocker: docker,
      })
    );

    await expect(
      service.spawn({ ...spawnOptions(), workingDir: ROOM_WORKSPACE })
    ).rejects.toMatchObject({
      code: 'BREAKOUT_CONTAINER_START_FAILED',
      message: expect.stringMatching(
        /chatroom-breakout-c1[\s\S]*Retire the room and create it again/
      ),
    });
    expect(docker.spawns).toEqual([]);
  });

  it('runs a room turn on a machine with no host opencode binary', async () => {
    const docker = createFakeDockerCli({ binaryPath: null });
    const { hostSpawn, result } = await spawnIntoRoom(docker, roomTarget(), {
      execSync: missingHostOpencode(),
    });

    expect(result.pid).toBe(4242);
    expect(hostSpawn).not.toHaveBeenCalled();
    expect(docker.spawns).toHaveLength(1);
  });

  /** A room session's metadata: host `workingDir` for bookkeeping, `/workspace` for the client. */
  function roomSession(overrides: Partial<SessionMetadata> = {}): SessionMetadata {
    return {
      sessionId: 'sess-1',
      machineId: 'm1',
      chatroomId: 'c1',
      role: 'builder',
      agentName: 'build',
      pid: 4321,
      createdAt: new Date().toISOString(),
      baseUrl: `http://127.0.0.1:${PUBLISHED_PORT}`,
      model: TEST_MODEL_OPENCODE,
      workingDir: ROOM_WORKSPACE,
      clientDirectory: '/workspace',
      ...overrides,
    };
  }

  it('resumes a host session without consulting the room at all', async () => {
    const store = new InMemorySessionMetadataStore();
    store.upsert(roomSession({ workingDir: '/tmp/test', clientDirectory: undefined }));
    const resolve = vi.fn(async () => roomTarget());
    const docker = createFakeDockerCli();
    const service = new OpenCodeSdkAgentService(
      createMockDeps({
        sessionMetadataStore: store,
        breakoutTargets: { resolve },
        breakoutDocker: docker,
      })
    );

    await service.resumeTurn(4321, 'resume prompt');

    expect(resolve).not.toHaveBeenCalled();
    expect(docker.calls).toEqual([]);
    expect(sharedPromptFn).toHaveBeenCalledWith({ sessionID: 'sess-1', text: 'resume prompt' });
  });

  it('refuses a container whose image has no opencode binary, naming the image', async () => {
    const target = roomTarget();
    const docker = createFakeDockerCli({
      binaryPath: null,
      respond: (args) =>
        args.some((arg) => arg.startsWith('command -v opencode'))
          ? { exitCode: 1 }
          : args[0] === 'inspect'
            ? { exitCode: 0, stdout: 'chatroom-breakout:dev\n' }
            : undefined,
    });
    const service = new OpenCodeSdkAgentService(
      createMockDeps({
        spawn: vi.fn(),
        breakoutTargets: { resolve: async () => target },
        breakoutDocker: docker,
      })
    );

    await expect(
      service.spawn({ ...spawnOptions(), workingDir: ROOM_WORKSPACE })
    ).rejects.toMatchObject({
      code: 'BREAKOUT_HARNESS_UNSUPPORTED',
      message: expect.stringContaining('chatroom-breakout:dev'),
    });
    expect(docker.spawns).toEqual([]);
  });

  it('kills the container-side server on stop', async () => {
    const target = roomTarget();
    const docker = createFakeDockerCli({ binaryPath: null });
    const kill = vi
      .fn()
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw new Error('ESRCH');
      });
    const { service, result } = await spawnIntoRoom(docker, target, { kill });

    await service.stop(result.pid);

    expect(docker.calls).toContainEqual({
      args: [
        'exec',
        'chatroom-breakout-c1',
        '/usr/local/bin/chatroom-exec-kill',
        expect.stringMatching(UUID),
        'SIGTERM',
      ],
      env: undefined,
    });
  });

  it('tears the container server down when the turn cannot start', async () => {
    sharedAgentListFn.mockImplementation(() => Promise.resolve({ data: [] }));
    const target = roomTarget();
    const docker = createFakeDockerCli({ binaryPath: null });
    const service = new OpenCodeSdkAgentService(
      createMockDeps({
        spawn: vi.fn(),
        breakoutTargets: { resolve: async () => target },
        breakoutDocker: docker,
      })
    );

    const spawnPromise = service.spawn({ ...spawnOptions(), workingDir: ROOM_WORKSPACE });
    await vi.waitFor(() => expect(docker.children).toHaveLength(1));
    docker.children[0]!.stdout.emit('data', Buffer.from(CONTAINER_LISTENING_LINE));

    await expect(spawnPromise).rejects.toThrow(/No usable opencode agent available/);
    expect(
      docker.calls.some((call) => call.args.includes('/usr/local/bin/chatroom-exec-kill'))
    ).toBe(true);
  });

  it('refuses a room path when no resolver is installed', async () => {
    const service = new OpenCodeSdkAgentService(createMockDeps({ spawn: vi.fn() }));

    await expect(
      service.spawn({ ...spawnOptions(), workingDir: getBreakoutWorkspaceDir('c1') })
    ).rejects.toMatchObject({ code: 'BREAKOUT_HARNESS_UNSUPPORTED' });
  });
});
