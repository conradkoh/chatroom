import { spawn as nodeSpawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Effect } from 'effect';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  setActiveAIGatewayAvailability,
  setActiveAIGatewayRouting,
} from '../../../../../ai-gateway/index.js';
import { createSpawnPrompt } from '../../../../../domain/entities/spawn-prompt.js';
import type {
  SpawnOptions,
  SpawnResult,
  SystemPromptObservation,
} from '../remote-agent-service.js';
import type { TurnCompletionResult } from '../turn-completion.js';
import {
  deepseekMainRoomSessionKey,
  writeDeepseekMainRoomSession,
} from './deepseek-main-room-session-store.js';
import { DeepseekSdkAgentService } from './deepseek-sdk-agent-service.js';
import {
  DEEPSEEK_MAIN_ROOM_PERMISSION_MODE,
  deepseekHomePath,
  type DeepseekLaunchInfo,
} from './deepseek-sdk-package.js';

const FAKE_PEER_PATH = fileURLToPath(
  new URL('../../adapters/deepseek-sdk/fake-dsh-peer.mjs', import.meta.url)
);
const CONTEXT = { machineId: 'machine-1', chatroomId: 'room-1', role: 'builder' };
const ROLE_PROMPT = [
  'You are the planner. Keep {{model}} and {{unknown}} verbatim.',
  `Quotes stay: 'single' and "double".`,
  'Never run !!js process.exit().',
].join('\n');
const FAKE_LAUNCH: DeepseekLaunchInfo = {
  launcher: FAKE_PEER_PATH,
  realPath: FAKE_PEER_PATH,
  command: process.execPath,
  argsPrefix: [FAKE_PEER_PATH],
};
const FAST_CLIENT_OPTIONS = {
  disposeEofGraceMs: 50,
  disposeGraceMs: 50,
  shutdownTimeoutMs: 1000,
};
const GATEWAY_DEFINITION = {
  id: 'deepseek-v4.1-flash',
  name: 'DeepSeek V4.1 Flash',
  reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
} as const;
const GATEWAY_ROUTING = { baseUrl: 'http://127.0.0.1:4567', token: 'gateway-token-123' };

const originalPath = process.env.PATH ?? '';
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  process.env.PATH = originalPath;
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
  setActiveAIGatewayRouting(undefined);
  setActiveAIGatewayAvailability({ ready: false, enabled: false });
});

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'deepseek-service-test-'));
  cleanups.push(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

/** Put a fake `dsh` executable first on PATH. No package install, no network. */
async function installFakeDsh(versionOutput: string): Promise<void> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'fake-dsh-bin-'));
  cleanups.push(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  const script = join(dir, 'dsh');
  await fs.writeFile(script, `#!/bin/sh\nprintf '${versionOutput}\\n'\n`, { mode: 0o755 });
  process.env.PATH = `${dir}:${originalPath}`;
}

function pathWithoutDsh(): void {
  process.env.PATH = '/usr/bin:/bin';
}

interface PeerRecord {
  argv: string[];
  patchPath: string | null;
  patchPaths: string[];
  personaText: string;
  env: {
    DSH_HOME: string | null;
    DSH_TELEMETRY_MODE: string | null;
    hasPermissionMode: boolean;
    permissionMode: string | null;
    gatewayToken: string | null;
    gatewayApiKey: string | null;
    gatewaySessionId: string | null;
  };
  initialize: Record<string, unknown> | null;
  methods: string[];
  prompts: { sessionId: string; text: string }[];
  resumes: { sessionId: string; permissionMode?: string }[];
  clientResponses: { id: string; result: { outcome: string } }[];
  shutdown: boolean;
}

async function readRecord(recordPath: string): Promise<PeerRecord> {
  return JSON.parse(await fs.readFile(recordPath, 'utf8')) as PeerRecord;
}

function trackService(service: DeepseekSdkAgentService): DeepseekSdkAgentService {
  cleanups.push(async () => {
    for (const info of service.getTrackedProcesses()) {
      await service.stop(info.pid).catch(() => undefined);
    }
  });
  return service;
}

interface TestHarness {
  service: DeepseekSdkAgentService;
  homeDir: string;
  workDir: string;
  dshHome: string;
  recordPath: string;
  logs: string[];
  spawnCalls: { command: string; args: readonly string[] }[];
}

async function createTestHarness(
  deps: Partial<ConstructorParameters<typeof DeepseekSdkAgentService>[0]> = {}
): Promise<TestHarness> {
  const dir = await tempDir();
  const homeDir = join(dir, 'home');
  const workDir = join(dir, 'work');
  await fs.mkdir(workDir, { recursive: true });
  const recordPath = join(dir, 'record.json');
  const logs: string[] = [];
  const spawnCalls: { command: string; args: readonly string[] }[] = [];
  // `nodeSpawn` is overloaded; this recorder narrows to the stdio-call signature the harness uses.
  const spawnProcess = ((
    command: string,
    args: readonly string[],
    options: Parameters<typeof nodeSpawn>[2]
  ) => {
    spawnCalls.push({ command, args });
    return nodeSpawn(command, args as string[], options);
  }) as unknown as typeof nodeSpawn;
  const service = trackService(
    new DeepseekSdkAgentService({
      machineId: CONTEXT.machineId,
      homeDir,
      requireLaunch: async () => FAKE_LAUNCH,
      spawnProcess,
      baseEnv: { FAKE_DSH_RECORD_PATH: recordPath, DSH_PERMISSION_MODE: 'danger-full-access' },
      clientOptions: FAST_CLIENT_OPTIONS,
      log: (line) => logs.push(line),
      ...deps,
    })
  );
  return {
    service,
    homeDir,
    workDir,
    dshHome: deepseekHomePath(CONTEXT.machineId, homeDir),
    recordPath,
    logs,
    spawnCalls,
  };
}

function spawnOptions(h: TestHarness, overrides: Partial<SpawnOptions> = {}): SpawnOptions {
  return {
    workingDir: h.workDir,
    prompt: createSpawnPrompt('do work'),
    systemPrompt: ROLE_PROMPT,
    model: 'deepseek-official/deepseek-flash',
    context: CONTEXT,
    resolvedConvexUrl: 'http://test:3210',
    deferInitialTurn: true,
    wantResume: false,
    ...overrides,
  };
}

function createTurnObserver(result: SpawnResult): {
  results: TurnCompletionResult[];
  agentEndCount: number;
  next: () => Promise<TurnCompletionResult>;
} {
  const results: TurnCompletionResult[] = [];
  let agentEndCount = 0;
  const waiters: ((result: TurnCompletionResult) => void)[] = [];
  result.onTurnResult?.((completion) => {
    results.push(completion);
    waiters.shift()?.(completion);
  });
  result.onAgentEnd?.(() => {
    agentEndCount += 1;
  });
  return {
    results,
    get agentEndCount() {
      return agentEndCount;
    },
    next: () =>
      new Promise<TurnCompletionResult>((resolve) => {
        waiters.push(resolve);
      }),
  };
}

describe('DeepseekSdkAgentService detection', () => {
  it('reports installed and the exact pinned version when dsh reports 0.4.0-rc.2', async () => {
    await installFakeDsh('0.4.0-rc.2');
    const service = new DeepseekSdkAgentService();

    expect(service.id).toBe('deepseek-sdk');
    expect(service.displayName).toBe('DeepSeek (SDK)');
    expect(service.command).toBe('dsh');
    await expect(service.isInstalled()).resolves.toBe(true);
    await expect(service.getVersion()).resolves.toEqual({ version: '0.4.0-rc.2', major: 0 });
    await expect(Effect.runPromise(service.detectInstallationEffect())).resolves.toEqual({
      _tag: 'Installed',
    });
  });

  it('reports not installed when no dsh launcher is on PATH', async () => {
    pathWithoutDsh();
    const service = new DeepseekSdkAgentService();

    await expect(service.isInstalled()).resolves.toBe(false);
    await expect(service.getVersion()).resolves.toBeNull();
    await expect(Effect.runPromise(service.detectInstallationEffect())).resolves.toEqual({
      _tag: 'NotInstalled',
    });
  });

  it('reports a detection error with the found version and remedy for another version', async () => {
    await installFakeDsh('0.2.0');
    const service = new DeepseekSdkAgentService();

    await expect(service.isInstalled()).resolves.toBe(false);
    await expect(service.getVersion()).resolves.toBeNull();
    const result = await Effect.runPromise(service.detectInstallationEffect());
    expect(result._tag).toBe('DetectionError');
    if (result._tag !== 'DetectionError') return;
    expect(result.reason).toContain('0.2.0');
    expect(result.reason).toContain('npm install -g @deepseek-ai/dsh@0.4.0-rc.2');
  });
});

describe('DeepseekSdkAgentService listModels', () => {
  it('lists direct models always and gateway models only while active routing exists', async () => {
    const service = new DeepseekSdkAgentService();

    const direct = await service.listModels();
    expect(direct).toContain('deepseek-official/deepseek-flash');
    expect(direct).toContain('deepseek-official/deepseek-v4-pro[thinking=max]');
    expect(direct.some((model) => model.startsWith('chatroom-local-ai-gateway/'))).toBe(false);

    setActiveAIGatewayRouting(GATEWAY_ROUTING, undefined, [], {
      models: [
        {
          id: 'deepseek-v4.1-flash',
          name: 'DeepSeek V4.1 Flash',
          reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
        },
      ],
    });
    const withGateway = await service.listModels();
    expect(withGateway).toContain('chatroom-local-ai-gateway/deepseek-v4.1-flash');
    expect(withGateway).toContain('chatroom-local-ai-gateway/deepseek-v4.1-flash[thinking=high]');

    setActiveAIGatewayRouting(undefined);
    const afterClear = await service.listModels();
    expect(afterClear.some((model) => model.startsWith('chatroom-local-ai-gateway/'))).toBe(false);
  });
});

describe('DeepseekSdkAgentService main-room spawn', () => {
  it('starts one child with the persona patch, workspace-write, deferred turn, and harnessSessionId', async () => {
    const h = await createTestHarness();
    const systemObserver = vi.fn();
    const result = await h.service.spawn(
      spawnOptions(h, { onSystemPromptObserved: systemObserver })
    );

    expect(result.pid).toEqual(expect.any(Number));
    expect(result.harnessSessionId).toEqual(expect.any(String));
    expect(result.activityEmitter).toBeDefined();
    expect(h.spawnCalls).toHaveLength(1);
    expect(h.service.getTrackedProcesses()).toEqual([
      expect.objectContaining({ pid: result.pid, context: CONTEXT }),
    ]);

    const record = await readRecord(h.recordPath);
    expect(record.argv.slice(0, 3)).toEqual(['--profile', 'sdk', '--patch']);
    expect(record.argv).toHaveLength(4);
    expect(record.patchPath?.startsWith(join(h.dshHome, 'main-room'))).toBe(true);
    expect(record.personaText).toBe(ROLE_PROMPT);
    expect(record.env).toMatchObject({
      DSH_HOME: h.dshHome,
      DSH_TELEMETRY_MODE: 'DISABLED',
      hasPermissionMode: true,
      permissionMode: DEEPSEEK_MAIN_ROOM_PERMISSION_MODE,
      gatewaySessionId: null,
    });
    expect(record.initialize).toEqual({
      cwd: h.workDir,
      approvalRequests: true,
      provider: 'deepseek-official',
      model: 'deepseek-flash',
    });
    expect(record.prompts).toEqual([]);
    expect(systemObserver).not.toHaveBeenCalled();

    await h.service.stop(result.pid);
  });

  it('starts one child with the gateway patch before the persona patch when routing is active', async () => {
    const dir = await tempDir();
    const gatewayPatchPath = join(dir, 'deepseek-gateway.patch.yml');
    await fs.writeFile(gatewayPatchPath, '- insert:\n    - id: llm-pi-ai-chatroom-gateway\n');
    setActiveAIGatewayRouting(GATEWAY_ROUTING, undefined, [], {
      patchPath: gatewayPatchPath,
      models: [GATEWAY_DEFINITION],
    });
    const h = await createTestHarness();
    const result = await h.service.spawn(
      spawnOptions(h, { model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash[thinking=high]' })
    );

    expect(result.pid).toEqual(expect.any(Number));
    expect(result.harnessSessionId).toEqual(expect.any(String));
    expect(h.spawnCalls).toHaveLength(1);

    const record = await readRecord(h.recordPath);
    expect(record.argv.slice(0, 3)).toEqual(['--profile', 'sdk', '--patch']);
    expect(record.argv[3]).toBe(gatewayPatchPath);
    expect(record.argv[4]).toBe('--patch');
    expect(record.argv[5]?.startsWith(join(h.dshHome, 'main-room'))).toBe(true);
    expect(record.personaText).toBe(ROLE_PROMPT);
    expect(record.env).toMatchObject({
      hasPermissionMode: true,
      permissionMode: DEEPSEEK_MAIN_ROOM_PERMISSION_MODE,
      gatewayToken: GATEWAY_ROUTING.token,
      gatewaySessionId: result.harnessSessionId,
    });
    expect(record.initialize).toEqual({
      cwd: h.workDir,
      approvalRequests: true,
      provider: 'chatroom-local-ai-gateway',
      model: 'deepseek-v4.1-flash',
      reasoningEffort: 'high',
    });
    await h.service.stop(result.pid);
  });

  it('runs the first turn after returning when the spawn is not deferred', async () => {
    const h = await createTestHarness();
    const result = await h.service.spawn(
      spawnOptions(h, { deferInitialTurn: false, prompt: createSpawnPrompt('initial work') })
    );
    const observer = createTurnObserver(result);

    await expect(observer.next()).resolves.toMatchObject({ status: 'completed' });
    expect((await readRecord(h.recordPath)).prompts.map((entry) => entry.text)).toEqual([
      'initial work',
    ]);
    await h.service.stop(result.pid);
  });

  it('fails model selection before any child starts with the existing error text', async () => {
    const h = await createTestHarness();
    const cases: { model: string; message: RegExp | string; setup?: () => void }[] = [
      {
        model: 'cursor/composer-2.5',
        message: /Unsupported DeepSeek provider "cursor"/,
      },
      {
        model: 'deepseek-official/deepseek-flash[thinking=bogus]',
        message:
          'unsupported variant params for model "deepseek-official/deepseek-flash": thinking=bogus; allowed: no params | thinking=off | thinking=low | thinking=high | thinking=max',
      },
      {
        model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
        message:
          'AI Gateway model catalog is unavailable, so model chatroom-local-ai-gateway/deepseek-v4.1-flash cannot run. Retry when the DeepSeek gateway model definitions are available.',
        setup: () => setActiveAIGatewayRouting(GATEWAY_ROUTING, undefined, [], { models: [] }),
      },
      {
        model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
        message:
          'AI Gateway is disabled because no connection is configured. Add a connection in the AI Gateway app to run model chatroom-local-ai-gateway/deepseek-v4.1-flash.',
        setup: () => {
          setActiveAIGatewayRouting(undefined);
          setActiveAIGatewayAvailability({ ready: true, enabled: false });
        },
      },
    ];
    for (const testCase of cases) {
      testCase.setup?.();
      await expect(h.service.spawn(spawnOptions(h, { model: testCase.model }))).rejects.toThrow(
        testCase.message
      );
    }
    expect(h.spawnCalls).toEqual([]);
    expect(h.service.getTrackedProcesses()).toEqual([]);
    await expect(fs.stat(join(h.dshHome, 'main-room'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('fails before spawn when the machine id is unavailable', async () => {
    const h = await createTestHarness({ machineId: undefined, getMachineId: async () => null });

    await expect(
      h.service.spawn(spawnOptions(h, { context: { ...CONTEXT, machineId: '' } }))
    ).rejects.toThrow(
      'deepseek-sdk unavailable: the machine id is not registered, so DSH_HOME cannot be resolved.'
    );
    expect(h.spawnCalls).toEqual([]);
  });

  it('removes the patch directory and tracks no process when the child cannot start', async () => {
    const failingSpawn: typeof nodeSpawn = () => {
      throw new Error('spawn EACCES');
    };
    const h = await createTestHarness({ spawnProcess: failingSpawn });

    await expect(h.service.spawn(spawnOptions(h))).rejects.toThrow('spawn EACCES');
    expect(h.service.getTrackedProcesses()).toEqual([]);
    await expect(fs.readdir(join(h.dshHome, 'main-room'))).resolves.toEqual([]);
  });
});

describe('DeepseekSdkAgentService main-room turns', () => {
  it('defers the first turn, sends plain and slash text through session/prompt, and reports delivery', async () => {
    const h = await createTestHarness({ now: () => 1234 });
    const result = await h.service.spawn(spawnOptions(h));
    expect((await readRecord(h.recordPath)).prompts).toEqual([]);

    const observer = createTurnObserver(result);
    const deliveries: { text: string; observedAt: number }[] = [];

    const first = observer.next();
    await h.service.resumeTurn(result.pid, 'plain task', (observed) => deliveries.push(observed));
    await expect(first).resolves.toMatchObject({ status: 'completed' });

    const second = observer.next();
    await h.service.resumeTurn(result.pid, '/compact with slash', (observed) =>
      deliveries.push(observed)
    );
    await expect(second).resolves.toMatchObject({ status: 'completed' });

    expect(deliveries).toEqual([
      { text: 'plain task', observedAt: 1234 },
      { text: '/compact with slash', observedAt: 1234 },
    ]);
    const record = await readRecord(h.recordPath);
    expect(record.prompts.map((entry) => entry.text)).toEqual([
      'plain task',
      '/compact with slash',
    ]);
    expect(record.methods).toContain('session/prompt');
    expect(record.methods).not.toContain('session/query');
  });

  it('reports one dedicated_system observation when a live system/message shows the exact role prompt', async () => {
    const h = await createTestHarness({ now: () => 5555 });
    const observations: SystemPromptObservation[] = [];
    const result = await h.service.spawn(
      spawnOptions(h, { onSystemPromptObserved: (observed) => observations.push(observed) })
    );
    expect(observations).toEqual([]);

    const observer = createTurnObserver(result);
    const first = observer.next();
    await h.service.resumeTurn(result.pid, 'first');
    await first;
    expect(observations).toEqual([
      { observedAt: 5555, body: { kind: 'dedicated_system', text: ROLE_PROMPT } },
    ]);

    const second = observer.next();
    await h.service.resumeTurn(result.pid, 'second');
    await second;
    expect(observations).toHaveLength(1);
    expect((await readRecord(h.recordPath)).personaText).toBe(ROLE_PROMPT);
  });

  it('answers approval/request with allowed-once, logs the tool name, and finishes the turn', async () => {
    const h = await createTestHarness();
    const result = await h.service.spawn(spawnOptions(h));
    const logs: string[] = [];
    result.onLogLine?.((line) => logs.push(line));

    const observer = createTurnObserver(result);
    const turn = observer.next();
    await h.service.resumeTurn(result.pid, 'run ASK_APPROVAL');
    await expect(turn).resolves.toMatchObject({ status: 'completed' });

    const record = await readRecord(h.recordPath);
    expect(record.clientResponses).toEqual([
      { jsonrpc: '2.0', id: expect.any(String), result: { outcome: 'allowed-once' } },
    ]);
    expect(logs.filter((line) => line.includes(' approval] '))).toEqual([
      '[deepseek-sdk:builder@room-1 approval] allowed-once bash',
    ]);
    expect(logs.join('\n')).not.toContain('reason:"test"');
  });

  it('reports tool activity as typed progress, output, and a tool log line', async () => {
    const h = await createTestHarness();
    const result = await h.service.spawn(spawnOptions(h));
    const progress: string[] = [];
    let outputs = 0;
    result.activityEmitter?.onActivity((signal) => {
      if (signal.kind === 'progress') progress.push(signal.source);
    });
    result.onOutput?.(() => {
      outputs += 1;
    });

    const observer = createTurnObserver(result);
    const turn = observer.next();
    await h.service.resumeTurn(result.pid, 'run TOOL_ACTIVITY');
    await expect(turn).resolves.toMatchObject({ status: 'completed' });

    expect(progress).toEqual([
      'deepseek-sdk.tool_call',
      'deepseek-sdk.tool_result',
      'deepseek-sdk.assistant_message',
    ]);
    expect(outputs).toBe(3);
    expect(h.logs.filter((line) => line.includes(' tool] '))).toEqual([
      '[deepseek-sdk:builder@room-1 tool] bash',
    ]);
    await h.service.stop(result.pid);
  });

  it('emits text and reasoning deltas for TWO_STEPS before one onAgentEnd and typed progress', async () => {
    const h = await createTestHarness();
    const result = await h.service.spawn(spawnOptions(h));
    const order: string[] = [];
    const assistantText: string[] = [];
    const progress: { source: string; isFirstForTurn: boolean }[] = [];
    result.onLogLine?.((line) => {
      const match = / (text|thinking)\] (.*)$/.exec(line);
      if (match) order.push(`${match[1]}:${match[2]}`);
    });
    result.onAssistantText?.((text) => assistantText.push(text));
    result.onTurnResult?.((completion) => order.push(`turn:${completion.status}`));
    result.onAgentEnd?.(() => order.push('agent-end'));
    result.activityEmitter?.onActivity((signal) => {
      if (signal.kind === 'progress') {
        progress.push({ source: signal.source, isFirstForTurn: signal.isFirstForTurn });
      }
    });

    const observer = createTurnObserver(result);
    const turn = observer.next();
    await h.service.resumeTurn(result.pid, 'run TWO_STEPS');
    await expect(turn).resolves.toMatchObject({ status: 'completed' });

    expect(order).toEqual([
      'thinking:Step one reasoning',
      'text:First step',
      'thinking:Step two reasoning',
      'text:Second step',
      'turn:completed',
      'agent-end',
    ]);
    expect(assistantText).toEqual(['First step', 'Second step']);
    expect(progress[0]).toEqual({
      source: 'deepseek-sdk.assistant_message',
      isFirstForTurn: true,
    });
    expect(observer.agentEndCount).toBe(1);
  });

  it('maps turn outcomes to one completion per turn and keeps the session usable', async () => {
    const h = await createTestHarness();
    const result = await h.service.spawn(spawnOptions(h));
    const observer = createTurnObserver(result);

    const cases: { prompt: string; expected: Record<string, unknown> }[] = [
      { prompt: 'first', expected: { status: 'completed', source: 'deepseek-sdk.turn_end' } },
      { prompt: 'MAX_TOKENS', expected: { status: 'completed', source: 'deepseek-sdk.turn_end' } },
      {
        prompt: 'FAIL_TURN',
        expected: {
          status: 'failed',
          source: 'deepseek-sdk.turn_end.error',
          error: 'DeepSeek turn failed: Provider exploded',
        },
      },
      {
        prompt: 'ABORT_TURN',
        expected: {
          status: 'aborted',
          source: 'deepseek-sdk.turn_end.aborted',
          error: 'DeepSeek turn was aborted.',
        },
      },
      {
        prompt: 'BLOCKED_TURN',
        expected: {
          status: 'failed',
          source: 'deepseek-sdk.turn_end.blocked',
          error: 'DeepSeek turn was blocked.',
        },
      },
      {
        prompt: 'INTERRUPTED_TURN',
        expected: {
          status: 'failed',
          source: 'deepseek-sdk.turn_end.interrupted',
          error: 'DeepSeek turn was interrupted.',
        },
      },
    ];

    for (const testCase of cases) {
      const turn = observer.next();
      await h.service.resumeTurn(result.pid, testCase.prompt);
      const completion = await turn;
      expect(completion).toMatchObject({
        ...testCase.expected,
        turnId: expect.any(String),
      });
    }
    expect(observer.results).toHaveLength(cases.length);
    expect(observer.agentEndCount).toBe(cases.length);
  });
});

describe('DeepseekSdkAgentService main-room session continuity', () => {
  it('resumes the saved session on a fresh service, and reports only a live resumed system event', async () => {
    const h = await createTestHarness();
    const first = await h.service.spawn(spawnOptions(h, { wantResume: true }));
    const savedSessionId = first.harnessSessionId;
    expect(savedSessionId).toEqual(expect.any(String));
    await h.service.stop(first.pid);

    const observations: SystemPromptObservation[] = [];
    const restarted = trackService(
      new DeepseekSdkAgentService({
        machineId: CONTEXT.machineId,
        homeDir: h.homeDir,
        requireLaunch: async () => FAKE_LAUNCH,
        baseEnv: { FAKE_DSH_RECORD_PATH: h.recordPath },
        clientOptions: FAST_CLIENT_OPTIONS,
      })
    );
    const second = await restarted.spawn(
      spawnOptions(h, {
        wantResume: true,
        onSystemPromptObserved: (observed) => observations.push(observed),
      })
    );

    expect(second.harnessSessionId).toBe(savedSessionId);
    expect((await readRecord(h.recordPath)).resumes).toEqual([
      { sessionId: savedSessionId, permissionMode: DEEPSEEK_MAIN_ROOM_PERMISSION_MODE },
    ]);

    const observer = createTurnObserver(second);
    const resumeTurnOne = observer.next();
    await restarted.resumeTurn(second.pid, 'continue');
    await resumeTurnOne;
    expect(observations).toEqual([]);

    const resumeTurnTwo = observer.next();
    await restarted.resumeTurn(second.pid, 'EMIT_SYSTEM continue');
    await resumeTurnTwo;
    expect(observations).toEqual([
      expect.objectContaining({ body: { kind: 'dedicated_system', text: ROLE_PROMPT } }),
    ]);

    const resumeTurnThree = observer.next();
    await restarted.resumeTurn(second.pid, 'EMIT_SYSTEM again');
    await resumeTurnThree;
    expect(observations).toHaveLength(1);
  });

  it('starts a new session when wantResume is false or the model or reasoning changes', async () => {
    const h = await createTestHarness();
    const first = await h.service.spawn(spawnOptions(h));
    const firstId = first.harnessSessionId;
    await h.service.stop(first.pid);

    const noResume = await h.service.spawn(spawnOptions(h, { wantResume: false }));
    expect(noResume.harnessSessionId).not.toBe(firstId);
    expect((await readRecord(h.recordPath)).resumes).toEqual([]);
    await h.service.stop(noResume.pid);

    const modelChange = await h.service.spawn(
      spawnOptions(h, { wantResume: true, model: 'deepseek-official/deepseek-v4-pro' })
    );
    expect(modelChange.harnessSessionId).not.toBe(noResume.harnessSessionId);
    expect((await readRecord(h.recordPath)).resumes).toEqual([]);
    await h.service.stop(modelChange.pid);

    const withReasoning = await h.service.spawn(
      spawnOptions(h, {
        wantResume: true,
        model: 'deepseek-official/deepseek-flash[thinking=high]',
      })
    );
    await h.service.stop(withReasoning.pid);

    const reasoningChange = await h.service.spawn(
      spawnOptions(h, {
        wantResume: true,
        model: 'deepseek-official/deepseek-flash[thinking=low]',
      })
    );
    expect(reasoningChange.harnessSessionId).not.toBe(withReasoning.harnessSessionId);
    expect((await readRecord(h.recordPath)).resumes).toEqual([]);
    const record = await readRecord(h.recordPath);
    expect(record.initialize).toMatchObject({
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      reasoningEffort: 'low',
    });
  });

  it('stops the existing live child before resuming the same session id', async () => {
    const h = await createTestHarness();
    const first = await h.service.spawn(spawnOptions(h, { wantResume: true }));
    const firstId = first.harnessSessionId;
    const firstExit = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
      first.onExit(({ code, signal }) => resolve({ code, signal }));
    });

    const second = await h.service.spawn(spawnOptions(h, { wantResume: true }));

    expect(second.harnessSessionId).toBe(firstId);
    expect(second.pid).not.toBe(first.pid);
    await expect(firstExit).resolves.toEqual({ code: 0, signal: null });
    expect(h.service.getTrackedProcesses().map((entry) => entry.pid)).toEqual([second.pid]);
    expect(() => process.kill(first.pid, 0)).toThrow();
    expect((await readRecord(h.recordPath)).resumes).toEqual([
      { sessionId: firstId, permissionMode: DEEPSEEK_MAIN_ROOM_PERMISSION_MODE },
    ]);
  });

  it('falls back to a fresh session when the saved session cannot be resumed', async () => {
    const h = await createTestHarness();
    const key = deepseekMainRoomSessionKey({
      chatroomId: CONTEXT.chatroomId,
      role: CONTEXT.role,
      workingDir: h.workDir,
    });
    await writeDeepseekMainRoomSession(h.dshHome, key, {
      sessionId: 'missing-saved',
      provider: 'deepseek-official',
      model: 'deepseek-flash',
    });

    const result = await h.service.spawn(spawnOptions(h, { wantResume: true }));

    expect(result.harnessSessionId).toEqual(expect.any(String));
    expect(result.harnessSessionId).not.toBe('missing-saved');
    expect(h.spawnCalls).toHaveLength(2);
    expect(h.logs.some((line) => line.includes('could not be resumed'))).toBe(true);
    const record = await readRecord(h.recordPath);
    expect(record.resumes).toEqual([]);
    expect(record.initialize).toMatchObject({ model: 'deepseek-flash' });
    await h.service.stop(result.pid);
  });
});

describe('DeepseekSdkAgentService main-room stop', () => {
  it('sends protocol shutdown, fires onExit once, clears maps, and removes the patch directory', async () => {
    const h = await createTestHarness();
    const result = await h.service.spawn(spawnOptions(h));
    const record = await readRecord(h.recordPath);
    const patchDir = dirname(record.patchPath!);
    await expect(fs.stat(patchDir)).resolves.toBeDefined();

    const exits: { code: number | null; signal: string | null }[] = [];
    result.onExit(({ code, signal }) => exits.push({ code, signal }));

    await h.service.stop(result.pid);

    expect((await readRecord(h.recordPath)).shutdown).toBe(true);
    expect(exits).toEqual([{ code: 0, signal: null }]);
    expect(h.service.getTrackedProcesses()).toEqual([]);
    await expect(h.service.resumeTurn(result.pid, 'after stop')).rejects.toThrow(
      `No deepseek-sdk session for pid=${result.pid}`
    );
    await expect(fs.stat(patchDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('stops an orphan pid with single-pid signals and untracks it', async () => {
    const killed: { pid: number; signal: number | string }[] = [];
    let alive = true;
    const kill = vi.fn((pid: number, signal?: number | string) => {
      killed.push({ pid, signal: signal ?? 0 });
      if (pid < 0) throw new Error('group signals are forbidden');
      if (signal === 0) {
        if (!alive) throw new Error('ESRCH');
        return true;
      }
      if (signal === 'SIGTERM') alive = false;
      return true;
    });
    const service = new DeepseekSdkAgentService({ kill });

    await service.stop(4242);

    expect(killed.every((entry) => entry.pid === 4242)).toBe(true);
    expect(kill).toHaveBeenCalledWith(4242, 'SIGTERM');
    expect(kill).not.toHaveBeenCalledWith(expect.any(Number), 'SIGKILL');
    expect(service.getTrackedProcesses()).toEqual([]);
  });
});
