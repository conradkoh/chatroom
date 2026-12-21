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
      headers: { 'x-chatroom-gateway-token': 'process.env.CHATROOM_LOCAL_AI_GATEWAY_TOKEN' },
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
});
