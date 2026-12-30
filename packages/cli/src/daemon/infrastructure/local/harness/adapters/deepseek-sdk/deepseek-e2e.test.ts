/**
 * End-to-end proof for the DeepSeek harness and gateway availability.
 *
 * Runs the real AI Gateway runtime, active routing, patch writer, and DeepSeek
 * harness against a scripted stdio `dsh` peer. No installed `dsh`, no OpenCode
 * catalog, no Pi SDK, and no network are used.
 */

import { spawn as nodeSpawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import { DeepseekSdkHarness } from './deepseek-harness.js';
import type { DeepseekTurnSettlement } from './deepseek-session.js';
import { aiGatewayDeepseekPatchPath } from '../../../../../ai-gateway/config/paths.js';
import {
  DEEPSEEK_GATEWAY_API_KEY_VALUE,
  createAIGateway,
  getActiveAIGatewayDeepseekModels,
  getActiveAIGatewayRouting,
  setActiveAIGatewayAvailability,
  setActiveAIGatewayRouting,
} from '../../../../../ai-gateway/index.js';
import type { AIGatewayRuntime } from '../../../../../ai-gateway/index.js';
import type { DirectHarnessSessionEvent } from '../../../../../domain/entities/direct-harness-session.js';
import type {
  HarnessSessionId,
  OpenCodeSessionId,
} from '../../../../../domain/entities/harness-session.js';
import {
  removeDeepseekMainRoomPatch,
  writeDeepseekMainRoomPatch,
} from '../../services/deepseek-sdk/deepseek-main-room-patch.js';
import { DEEPSEEK_MAIN_ROOM_PERMISSION_MODE } from '../../services/deepseek-sdk/deepseek-sdk-package.js';
import type { OpencodeProviderModel } from '../../services/opencode-sdk/opencode-model-catalog.js';

const FAKE_PEER_PATH = fileURLToPath(new URL('./fake-dsh-peer.mjs', import.meta.url));
const GATEWAY_DEFINITIONS = [
  {
    id: 'deepseek-v4.1-flash',
    name: 'DeepSeek V4.1 Flash',
    reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
  },
];

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
  setActiveAIGatewayRouting(undefined);
  setActiveAIGatewayAvailability({ ready: false, enabled: false });
});

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'deepseek-e2e-test-'));
  cleanups.push(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

function trackRuntime(runtime: AIGatewayRuntime): AIGatewayRuntime {
  cleanups.push(async () => {
    await runtime.stop();
  });
  return runtime;
}

describe('DeepSeek harness gateway end-to-end proof', () => {
  it('lists gateway models, spawns with the patch and token env, streams a turn, and reacts to gateway lifecycle', async () => {
    const home = await tempDir();
    const workDir = await tempDir();
    const machineId = 'machine-deepseek-e2e';
    const recordPath = join(home, 'peer-record.json');
    const dshHome = join(home, 'deepseek-home');

    const runtime = trackRuntime(
      createAIGateway({
        machineId,
        homeDir: home,
        upstreamBaseUrl: 'http://127.0.0.1:1',
        port: 0,
        log: () => undefined,
        // No OpenCode catalog and no Pi SDK definitions are used.
        fetchRawModelCatalog: async () => [],
        loadPiGatewayModelDefinitions: async () => [{ id: 'pi-fixture-model' }],
        loadDeepseekGatewayModelDefinitions: async () => GATEWAY_DEFINITIONS,
      })
    );

    const spawnCalls: string[] = [];
    const spawnProcess = ((
      command: string,
      args: readonly string[],
      options: object
    ): ReturnType<typeof nodeSpawn> => {
      spawnCalls.push(args.join(' '));
      return nodeSpawn(command, args as string[], options as never);
    }) as unknown as typeof nodeSpawn;

    const harness = new DeepseekSdkHarness({
      cwd: workDir,
      launch: {
        launcher: FAKE_PEER_PATH,
        realPath: FAKE_PEER_PATH,
        command: process.execPath,
        argsPrefix: [FAKE_PEER_PATH],
      },
      dshHome,
      baseEnv: { FAKE_DSH_RECORD_PATH: recordPath },
      spawnProcess,
      clientOptions: { disposeEofGraceMs: 50, disposeGraceMs: 50, shutdownTimeoutMs: 1000 },
    });
    cleanups.push(async () => {
      await harness.close();
    });

    await runtime.start();
    const status = runtime.getStatus();
    if (status.state !== 'ready') throw new Error('expected ready gateway');
    const connection = await runtime.createConnection({
      label: 'Primary',
      apiKey: 'key-e2e-deepseek-1111',
    });
    const routing = runtime.getRouting();
    if (!routing) throw new Error('expected active routing');

    const patchPath = aiGatewayDeepseekPatchPath(machineId, home);
    expect(getActiveAIGatewayDeepseekModels()).toEqual(GATEWAY_DEFINITIONS);

    // Gateway listing includes DeepSeek gateway models with thinking variants.
    const listed = await harness.models();
    expect(listed.map((model) => model.id)).toContain(
      'chatroom-local-ai-gateway/deepseek-v4.1-flash[thinking=high]'
    );
    expect((await harness.listProviders()).map((provider) => provider.providerID)).toEqual([
      'deepseek-official',
      'chatroom-local-ai-gateway',
    ]);

    // A gateway session passes --patch and the gateway env, with no token literal in the patch.
    const session = await harness.newSession({
      model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash[thinking=high]',
    });
    expect(spawnCalls).toHaveLength(1);
    expect(spawnCalls[0]).toContain('--profile sdk');
    expect(spawnCalls[0]).toContain(`--patch ${patchPath}`);
    expect(spawnCalls[0]).not.toContain(routing.token);

    const record = JSON.parse(await fs.readFile(recordPath, 'utf8')) as {
      argv: string[];
      patchPath: string | null;
      patchText: string | null;
      env: {
        DSH_HOME: string | null;
        DSH_TELEMETRY_MODE: string | null;
        hasPermissionMode: boolean;
        gatewayToken: string | null;
        gatewayApiKey: string | null;
        gatewaySessionId: string | null;
      };
      initialize: Record<string, unknown> | null;
      prompts: { sessionId: string; text: string }[];
      shutdown: boolean;
    };

    expect(record.patchPath).toBe(patchPath);
    expect(record.env).toMatchObject({
      DSH_HOME: dshHome,
      DSH_TELEMETRY_MODE: 'DISABLED',
      hasPermissionMode: false,
      gatewayToken: routing.token,
      gatewayApiKey: DEEPSEEK_GATEWAY_API_KEY_VALUE,
      gatewaySessionId: session.opencodeSessionId,
    });
    expect(record.initialize).toEqual({
      cwd: expect.any(String),
      approvalRequests: true,
      provider: 'chatroom-local-ai-gateway',
      model: 'deepseek-v4.1-flash',
      reasoningEffort: 'high',
    });
    expect(record.initialize).not.toHaveProperty('maxTokens');

    const patchText = record.patchText ?? '';
    expect(patchText).toContain(
      'x-chatroom-gateway-token: !!js process.env.CHATROOM_LOCAL_AI_GATEWAY_TOKEN'
    );
    expect(patchText).toContain(
      'x-opencode-session: !!js process.env.CHATROOM_LOCAL_AI_GATEWAY_SESSION_ID'
    );
    expect(patchText).toContain('apiKeyEnv: CHATROOM_LOCAL_AI_GATEWAY_API_KEY');
    expect(patchText).toContain(`baseURL: http://127.0.0.1:${status.port}/v1`);
    expect(patchText).toContain('thinkingFormat: deepseek');
    expect(patchText).not.toContain(routing.token);

    const parsedPatch = parse(patchText, { logLevel: 'silent' }) as {
      insert: { id: string; name: string; config: Record<string, unknown> }[];
    }[];
    const routeRow = parsedPatch[0]?.insert[0];
    expect(routeRow?.id).toBe('llm-pi-ai-chatroom-gateway');
    expect(routeRow?.name).toBe('@deepseek-ai/dsh-llm-pi-ai/provider');
    expect(routeRow?.config).toMatchObject({
      provider: 'chatroom-local-ai-gateway',
      displayName: 'Chatroom Local AI Gateway',
      apiKeyEnv: 'CHATROOM_LOCAL_AI_GATEWAY_API_KEY',
      api: 'openai-completions',
      baseURL: `http://127.0.0.1:${status.port}/v1`,
      compat: { thinkingFormat: 'deepseek' },
      headers: {
        'x-chatroom-gateway-token': 'process.env.CHATROOM_LOCAL_AI_GATEWAY_TOKEN',
        'x-opencode-session': 'process.env.CHATROOM_LOCAL_AI_GATEWAY_SESSION_ID',
      },
      models: [
        {
          id: 'deepseek-v4.1-flash',
          name: 'DeepSeek V4.1 Flash',
          reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
        },
      ],
    });

    // A prompt streams text and reasoning deltas, emits one session.idle, and closes cleanly.
    const events: DirectHarnessSessionEvent[] = [];
    session.onEvent((event) => events.push(event));
    await session.prompt({ agent: 'builder', parts: [{ type: 'text', text: 'hello e2e' }] });

    const deltas = events.filter((event) => event.type === 'message.part.delta');
    expect(deltas.map((event) => event.payload)).toEqual([
      { messageID: 'msg-assistant-1', delta: 'thinking about it', partType: 'reasoning' },
      { messageID: 'msg-assistant-1', delta: 'Hello ', partType: 'text' },
      { messageID: 'msg-assistant-1', delta: 'world', partType: 'text' },
    ]);
    expect(events.filter((event) => event.type === 'session.idle')).toHaveLength(1);
    expect(events[events.length - 1]?.type).toBe('session.idle');

    const afterPrompt = JSON.parse(await fs.readFile(recordPath, 'utf8')) as {
      prompts: { sessionId: string; text: string }[];
    };
    expect(afterPrompt.prompts).toMatchObject([
      { sessionId: session.opencodeSessionId, text: 'hello e2e' },
    ]);

    await session.close();
    const afterClose = JSON.parse(await fs.readFile(recordPath, 'utf8')) as { shutdown: boolean };
    expect(afterClose.shutdown).toBe(true);

    // Deleting the last connection clears routing and hides gateway entries live.
    await runtime.deleteConnection({ id: connection.id });
    expect(getActiveAIGatewayRouting()).toBeUndefined();
    expect((await harness.models()).map((model) => model.id)).not.toContain(
      'chatroom-local-ai-gateway/deepseek-v4.1-flash[thinking=high]'
    );
    expect((await harness.listProviders()).map((provider) => provider.providerID)).toEqual([
      'deepseek-official',
    ]);

    // A new gateway-model session fails before spawn with the disabled message.
    const spawnsBeforeDisabled = spawnCalls.length;
    await expect(
      harness.newSession({ model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash' })
    ).rejects.toThrow(
      'AI Gateway is disabled because no connection is configured. Add a connection in the AI Gateway app to run model chatroom-local-ai-gateway/deepseek-v4.1-flash.'
    );
    expect(spawnCalls).toHaveLength(spawnsBeforeDisabled);

    // Catalog-unavailable: the gateway is enabled but publishes no DeepSeek definitions.
    await runtime.stop();
    const emptyHome = await tempDir();
    const emptyRuntime = trackRuntime(
      createAIGateway({
        machineId: 'machine-deepseek-e2e-empty',
        homeDir: emptyHome,
        upstreamBaseUrl: 'http://127.0.0.1:1',
        port: 0,
        log: () => undefined,
        fetchRawModelCatalog: async () => [],
        loadPiGatewayModelDefinitions: async () => [{ id: 'pi-fixture-model' }],
        loadDeepseekGatewayModelDefinitions: async () => [],
      })
    );
    await emptyRuntime.start();
    await emptyRuntime.createConnection({ label: 'Primary', apiKey: 'key-e2e-empty-2222' });
    expect(getActiveAIGatewayDeepseekModels()).toEqual([]);
    expect(getActiveAIGatewayRouting()).toBeDefined();

    const spawnsBeforeCatalog = spawnCalls.length;
    await expect(
      harness.newSession({ model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash' })
    ).rejects.toThrow(
      'AI Gateway model catalog is unavailable, so model chatroom-local-ai-gateway/deepseek-v4.1-flash cannot run. Retry when the DeepSeek gateway model definitions are available.'
    );
    expect(spawnCalls).toHaveLength(spawnsBeforeCatalog);
    // Direct models stay available with no gateway models.
    expect((await harness.models()).map((model) => model.id)).toContain(
      'deepseek-official/deepseek-flash'
    );
  });

  it('lists and spawns a freshly live gateway model after a manual refresh', async () => {
    const home = await tempDir();
    const workDir = await tempDir();
    const machineId = 'machine-deepseek-e2e-refresh';
    const recordPath = join(home, 'peer-record-refresh.json');
    const dshHome = join(home, 'deepseek-home');
    const liveDeepseek: OpencodeProviderModel = {
      id: 'deepseek-v4.1-flash',
      modelID: 'deepseek-v4.1-flash',
      providerID: 'opencode-go',
      name: 'DeepSeek V4.1 Flash',
      type: 'chat',
      enabled: true,
      variants: [{ id: 'low' }, { id: 'high' }, { id: 'max' }],
    };
    const liveMuse: OpencodeProviderModel = {
      id: 'muse-ember-1.1',
      modelID: 'muse-ember-1.1',
      providerID: 'opencode-go',
      name: 'Muse Ember 1.1',
      type: 'chat',
      enabled: true,
      limit: { context: 1048576, output: 270000 },
      variants: [
        { id: 'minimal' },
        { id: 'low' },
        { id: 'medium' },
        { id: 'high' },
        { id: 'xhigh' },
        { id: 'max' },
      ],
    };
    let rawCatalog: OpencodeProviderModel[] = [liveDeepseek];

    const runtime = trackRuntime(
      createAIGateway({
        machineId,
        homeDir: home,
        upstreamBaseUrl: 'http://127.0.0.1:1',
        port: 0,
        log: () => undefined,
        fetchRawModelCatalog: async () => rawCatalog,
        loadPiGatewayModelDefinitions: async () => [{ id: 'pi-fixture-model' }],
        loadDeepseekGatewayModelDefinitions: async () => GATEWAY_DEFINITIONS,
      })
    );

    const spawnCalls: string[] = [];
    const spawnProcess = ((
      command: string,
      args: readonly string[],
      options: object
    ): ReturnType<typeof nodeSpawn> => {
      spawnCalls.push(args.join(' '));
      return nodeSpawn(command, args as string[], options as never);
    }) as unknown as typeof nodeSpawn;

    const harness = new DeepseekSdkHarness({
      cwd: workDir,
      launch: {
        launcher: FAKE_PEER_PATH,
        realPath: FAKE_PEER_PATH,
        command: process.execPath,
        argsPrefix: [FAKE_PEER_PATH],
      },
      dshHome,
      baseEnv: { FAKE_DSH_RECORD_PATH: recordPath },
      spawnProcess,
      clientOptions: { disposeEofGraceMs: 50, disposeGraceMs: 50, shutdownTimeoutMs: 1000 },
    });
    cleanups.push(async () => {
      await harness.close();
    });

    await runtime.start();
    await runtime.createConnection({ label: 'Primary', apiKey: 'key-e2e-refresh-1111' });
    expect((await harness.models()).map((model) => model.id)).not.toContain(
      'chatroom-local-ai-gateway/muse-ember-1.1[thinking=high]'
    );

    rawCatalog = [liveDeepseek, liveMuse];
    await runtime.refreshModelCatalog();

    expect((await harness.models()).map((model) => model.id)).toContain(
      'chatroom-local-ai-gateway/muse-ember-1.1[thinking=high]'
    );

    const patchPath = aiGatewayDeepseekPatchPath(machineId, home);
    const session = await harness.newSession({
      model: 'chatroom-local-ai-gateway/muse-ember-1.1[thinking=high]',
    });
    expect(spawnCalls).toHaveLength(1);
    expect(spawnCalls[0]).toContain(`--patch ${patchPath}`);

    const record = JSON.parse(await fs.readFile(recordPath, 'utf8')) as {
      patchPath: string | null;
      patchText: string | null;
      env: { gatewaySessionId: string | null };
      initialize: Record<string, unknown> | null;
    };
    expect(record.patchPath).toBe(patchPath);
    expect(record.patchText).toContain('id: muse-ember-1.1');
    expect(record.patchText).toContain(
      'x-opencode-session: !!js process.env.CHATROOM_LOCAL_AI_GATEWAY_SESSION_ID'
    );
    expect(record.env.gatewaySessionId).toBe(session.opencodeSessionId);
    expect(record.initialize).toEqual({
      cwd: expect.any(String),
      approvalRequests: true,
      provider: 'chatroom-local-ai-gateway',
      model: 'muse-ember-1.1',
      reasoningEffort: 'high',
    });
    await session.close();
  });
});

describe('DeepSeek harness main-room end-to-end proof', () => {
  it('applies the persona patch, answers approval/request with allowed-once, and emits two committed steps before one turn completion', async () => {
    const home = await tempDir();
    const workDir = await tempDir();
    const dshHome = join(home, 'deepseek-home');
    const recordPath = join(home, 'peer-record.json');
    const rolePrompt = [
      'You are the planner. Keep {{model}} and {{unknown}} verbatim.',
      'Quotes stay: "double" and \'single\'. Newline next.',
      'Never run !!js process.exit().',
    ].join('\n');

    const personaPatch = await writeDeepseekMainRoomPatch({
      dshHome,
      sessionId: 'main-room-e2e',
      rolePrompt,
    });
    const firstPatchPath = join(home, 'first.patch.yml');
    await fs.writeFile(firstPatchPath, '- id: unused-row\n');

    const order: string[] = [];
    const approvals: string[] = [];
    const systemMessages: unknown[] = [];
    const harness = new DeepseekSdkHarness({
      cwd: workDir,
      launch: {
        launcher: FAKE_PEER_PATH,
        realPath: FAKE_PEER_PATH,
        command: process.execPath,
        argsPrefix: [FAKE_PEER_PATH],
      },
      dshHome,
      baseEnv: {
        FAKE_DSH_RECORD_PATH: recordPath,
        DSH_PERMISSION_MODE: 'danger-full-access',
      },
      extraPatchPaths: [firstPatchPath, personaPatch.patchPath],
      permissionMode: DEEPSEEK_MAIN_ROOM_PERMISSION_MODE,
      onClient: (client) => {
        client.onRequest(async (method, params) => {
          if (method === 'approval/request') {
            approvals.push(typeof params.toolName === 'string' ? params.toolName : 'unknown');
            return { outcome: 'allowed-once' };
          }
          throw new Error(`Method not found: ${method}`);
        });
      },
      sessionCallbacks: {
        onSystemMessage: (message) => {
          systemMessages.push(message);
          order.push('system');
        },
        onAssistantMessage: ({ messageId }) => order.push(`assistant:${messageId}`),
        onTurnSettled: (settlement) => order.push(`settled:${settlement.reasonKind}`),
      },
      clientOptions: { disposeEofGraceMs: 50, disposeGraceMs: 50, shutdownTimeoutMs: 1000 },
    });
    cleanups.push(async () => {
      await harness.close();
      await removeDeepseekMainRoomPatch(personaPatch);
    });

    const session = await harness.newSession({
      model: 'deepseek-official/deepseek-flash',
      harnessSessionId: 'main-room-e2e' as HarnessSessionId,
    });
    const idle = new Promise<void>((resolve) => {
      session.onEvent((event) => {
        if (event.type === 'message.part.delta') {
          const payload = event.payload as { messageID: string; partType: string };
          order.push(`delta:${payload.messageID}:${payload.partType}`);
        }
        if (event.type === 'session.idle') {
          order.push('idle');
          resolve();
        }
      });
    });

    await session.startPrompt({
      agent: 'planner',
      parts: [{ type: 'text', text: 'run TWO_STEPS ASK_APPROVAL' }],
    });
    await idle;

    expect(order).toEqual([
      'system',
      'assistant:msg-assistant-1-step-1',
      'delta:msg-assistant-1-step-1:reasoning',
      'delta:msg-assistant-1-step-1:text',
      'assistant:msg-assistant-1-step-2',
      'delta:msg-assistant-1-step-2:reasoning',
      'delta:msg-assistant-1-step-2:text',
      'settled:completed',
      'idle',
    ]);

    const systemMessage = systemMessages[0] as { content: unknown[] };
    expect(systemMessages).toHaveLength(1);
    expect(systemMessage.content[1]).toEqual({ type: 'text', text: rolePrompt });

    const record = JSON.parse(await fs.readFile(recordPath, 'utf8')) as {
      argv: string[];
      personaText: string;
      env: { permissionMode: string | null; hasPermissionMode: boolean };
      initialize: Record<string, unknown> | null;
      prompts: { text: string }[];
      clientResponses: { id: string; result: { outcome: string } }[];
    };
    expect(record.argv).toEqual([
      '--profile',
      'sdk',
      '--patch',
      firstPatchPath,
      '--patch',
      personaPatch.patchPath,
    ]);
    expect(record.personaText).toBe(rolePrompt);
    expect(record.env).toMatchObject({
      hasPermissionMode: true,
      permissionMode: DEEPSEEK_MAIN_ROOM_PERMISSION_MODE,
    });
    expect(record.initialize).toEqual({
      cwd: workDir,
      approvalRequests: true,
      provider: 'deepseek-official',
      model: 'deepseek-flash',
    });
    expect(approvals).toEqual(['bash']);
    expect(record.clientResponses).toEqual([
      { jsonrpc: '2.0', id: expect.any(String), result: { outcome: 'allowed-once' } },
    ]);
    expect(record.prompts).toMatchObject([{ text: 'run TWO_STEPS ASK_APPROVAL' }]);
  });

  it('covers resumed launches, EMIT_SYSTEM, permissionMode on session/resume, and INTERRUPTED_TURN', async () => {
    const home = await tempDir();
    const workDir = await tempDir();
    const dshHome = join(home, 'deepseek-home');
    const recordPath = join(home, 'peer-record-resume.json');
    const rolePrompt = 'Role prompt for resume {{model}}';
    const personaPatch = await writeDeepseekMainRoomPatch({
      dshHome,
      sessionId: 'resumed-session',
      rolePrompt,
    });

    const systemEvents: string[] = [];
    const settlements: DeepseekTurnSettlement[] = [];
    const settlementWaiters: ((settlement: DeepseekTurnSettlement) => void)[] = [];
    const nextSettlement = (): Promise<DeepseekTurnSettlement> =>
      new Promise((resolve) => settlementWaiters.push(resolve));

    const harness = new DeepseekSdkHarness({
      cwd: workDir,
      launch: {
        launcher: FAKE_PEER_PATH,
        realPath: FAKE_PEER_PATH,
        command: process.execPath,
        argsPrefix: [FAKE_PEER_PATH],
      },
      dshHome,
      baseEnv: { FAKE_DSH_RECORD_PATH: recordPath },
      extraPatchPaths: [personaPatch.patchPath],
      permissionMode: DEEPSEEK_MAIN_ROOM_PERMISSION_MODE,
      sessionCallbacks: {
        onSystemMessage: () => systemEvents.push('system'),
        onTurnSettled: (settlement) => {
          settlements.push(settlement);
          settlementWaiters.shift()?.(settlement);
        },
      },
      clientOptions: { disposeEofGraceMs: 50, disposeGraceMs: 50, shutdownTimeoutMs: 1000 },
    });
    cleanups.push(async () => {
      await harness.close();
      await removeDeepseekMainRoomPatch(personaPatch);
    });

    const session = await harness.resumeSession('resumed-session' as OpenCodeSessionId, {
      model: 'deepseek-official/deepseek-flash',
    });

    // A resumed launch with an unchanged prompt emits no system/message.
    const firstSettlement = nextSettlement();
    await session.startPrompt({ agent: 'planner', parts: [{ type: 'text', text: 'continue' }] });
    await expect(firstSettlement).resolves.toEqual({
      status: 'completed',
      reasonKind: 'completed',
    });
    expect(systemEvents).toEqual([]);

    // EMIT_SYSTEM forces one system/message on the resumed launch.
    const secondSettlement = nextSettlement();
    await session.startPrompt({
      agent: 'planner',
      parts: [{ type: 'text', text: 'EMIT_SYSTEM continue' }],
    });
    await expect(secondSettlement).resolves.toEqual({
      status: 'completed',
      reasonKind: 'completed',
    });
    expect(systemEvents).toEqual(['system']);

    // INTERRUPTED_TURN maps to one failed settlement.
    const thirdSettlement = nextSettlement();
    await session.startPrompt({
      agent: 'planner',
      parts: [{ type: 'text', text: 'INTERRUPTED_TURN' }],
    });
    await expect(thirdSettlement).resolves.toEqual({
      status: 'failed',
      reasonKind: 'interrupted',
      error: 'DeepSeek turn was interrupted.',
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settlements).toHaveLength(3);

    const record = JSON.parse(await fs.readFile(recordPath, 'utf8')) as {
      resumes: { sessionId: string; permissionMode?: string }[];
      env: { permissionMode: string | null };
    };
    expect(record.resumes).toEqual([
      { sessionId: 'resumed-session', permissionMode: DEEPSEEK_MAIN_ROOM_PERMISSION_MODE },
    ]);
    expect(record.env.permissionMode).toBe(DEEPSEEK_MAIN_ROOM_PERMISSION_MODE);
  });
});
