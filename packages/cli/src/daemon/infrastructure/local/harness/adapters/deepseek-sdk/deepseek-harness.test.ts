import { spawn as nodeSpawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { DeepseekSdkHarness, startDeepseekSdkHarnessWithDeps } from './deepseek-harness.js';
import type { DeepseekSessionCallbacks, DeepseekTurnSettlement } from './deepseek-session.js';
import {
  DEEPSEEK_GATEWAY_API_KEY_VALUE,
  setActiveAIGatewayAvailability,
  setActiveAIGatewayRouting,
} from '../../../../../ai-gateway/index.js';
import type {
  HarnessSessionId,
  OpenCodeSessionId,
} from '../../../../../domain/entities/harness-session.js';
import type { DeepseekRpcClient } from '../../services/deepseek-sdk/deepseek-rpc-client.js';
import type { DeepseekPermissionMode } from '../../services/deepseek-sdk/deepseek-sdk-package.js';

const FAKE_PEER_PATH = fileURLToPath(new URL('./fake-dsh-peer.mjs', import.meta.url));
const ROUTING = { baseUrl: 'http://127.0.0.1:4567', token: 'gateway-token-123' };
const GATEWAY_DEFINITION = {
  id: 'deepseek-v4.1-flash',
  name: 'DeepSeek V4.1 Flash',
  reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
} as const;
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
  const dir = await fs.mkdtemp(join(tmpdir(), 'deepseek-harness-test-'));
  cleanups.push(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

interface PeerRecord {
  argv: string[];
  profile: string | null;
  patchPath: string | null;
  patchText: string | null;
  cwd: string;
  env: {
    DSH_HOME: string | null;
    DSH_TELEMETRY_MODE: string | null;
    hasPermissionMode: boolean;
    gatewayToken: string | null;
    gatewayApiKey: string | null;
    gatewaySessionId: string | null;
    deepseekApiKey: string | null;
    deepseekBaseUrl: string | null;
  };
  initialize: Record<string, unknown> | null;
  prompts: { sessionId: string; text: string; contentBlocks: unknown }[];
  resumes: { sessionId: string; permissionMode?: string }[];
  shutdown: boolean;
}

async function readRecord(recordPath: string): Promise<PeerRecord> {
  return JSON.parse(await fs.readFile(recordPath, 'utf8')) as PeerRecord;
}

async function createHarness(
  options: {
    useRecord?: boolean | undefined;
    cwd?: string | undefined;
    dshHome?: string | undefined;
    baseEnv?: NodeJS.ProcessEnv | undefined;
    spawnProcess?: typeof nodeSpawn | undefined;
    log?: ((line: string) => void) | undefined;
    extraPatchPaths?: readonly string[] | undefined;
    permissionMode?: DeepseekPermissionMode | undefined;
    onClient?: ((client: DeepseekRpcClient) => void) | undefined;
    sessionCallbacks?: DeepseekSessionCallbacks | undefined;
  } = {}
): Promise<{
  harness: DeepseekSdkHarness;
  cwd: string;
  dshHome: string;
  recordPath: string | undefined;
}> {
  const dir = await tempDir();
  const cwd = options.cwd ?? join(dir, 'work');
  const dshHome = options.dshHome ?? join(dir, 'deepseek-home');
  await fs.mkdir(cwd, { recursive: true });
  const recordPath = options.useRecord === false ? undefined : join(dir, 'record.json');
  const baseEnv: NodeJS.ProcessEnv = {
    DSH_PERMISSION_MODE: 'danger-full-access',
    DEEPSEEK_API_KEY: 'user-deepseek-key',
    ...(recordPath ? { FAKE_DSH_RECORD_PATH: recordPath } : {}),
    ...options.baseEnv,
  };
  const harness = new DeepseekSdkHarness({
    cwd,
    launch: {
      launcher: FAKE_PEER_PATH,
      realPath: FAKE_PEER_PATH,
      command: process.execPath,
      argsPrefix: [FAKE_PEER_PATH],
    },
    dshHome,
    baseEnv,
    ...(options.spawnProcess ? { spawnProcess: options.spawnProcess } : {}),
    ...(options.log ? { log: options.log } : {}),
    ...(options.extraPatchPaths ? { extraPatchPaths: options.extraPatchPaths } : {}),
    ...(options.permissionMode !== undefined ? { permissionMode: options.permissionMode } : {}),
    ...(options.onClient ? { onClient: options.onClient } : {}),
    ...(options.sessionCallbacks ? { sessionCallbacks: options.sessionCallbacks } : {}),
    clientOptions: {
      disposeEofGraceMs: 50,
      disposeGraceMs: 50,
      shutdownTimeoutMs: 1000,
    },
  });
  return { harness, cwd, dshHome, recordPath };
}

describe('DeepseekSdkHarness listings', () => {
  it('lists a single primary builder agent', async () => {
    const { harness } = await createHarness();
    await expect(harness.listAgents()).resolves.toEqual([{ name: 'builder', mode: 'primary' }]);
    await harness.close();
  });

  it('lists direct models always and gateway models only while active routing exists', async () => {
    const { harness } = await createHarness();
    const direct = await harness.models();
    expect(direct.map((model) => model.id)).toContain('deepseek-official/deepseek-flash');
    expect(direct.some((model) => model.provider === 'chatroom-local-ai-gateway')).toBe(false);
    expect((await harness.listProviders()).map((provider) => provider.providerID)).toEqual([
      'deepseek-official',
    ]);

    setActiveAIGatewayRouting(ROUTING, undefined, [], { models: [GATEWAY_DEFINITION] });
    const withGateway = await harness.models();
    expect(withGateway.map((model) => model.id)).toContain(
      'chatroom-local-ai-gateway/deepseek-v4.1-flash[thinking=high]'
    );
    expect((await harness.listProviders()).map((provider) => provider.providerID)).toEqual([
      'deepseek-official',
      'chatroom-local-ai-gateway',
    ]);

    setActiveAIGatewayRouting(undefined);
    expect((await harness.models()).map((model) => model.id)).not.toContain(
      'chatroom-local-ai-gateway/deepseek-v4.1-flash[thinking=high]'
    );
    await harness.close();
  });
});

describe('DeepseekSdkHarness newSession', () => {
  it('spawns dsh --profile sdk, sets the managed env, and initializes the direct route without maxTokens', async () => {
    const { harness, cwd, dshHome, recordPath } = await createHarness();
    const session = await harness.newSession({
      model: 'deepseek-official/deepseek-flash[thinking=high]',
      title: 'My DeepSeek session',
      harnessSessionId: 'sess-direct' as HarnessSessionId,
    });
    expect(session.opencodeSessionId).toBe('sess-direct');
    expect(session.sessionTitle).toBe('My DeepSeek session');

    const record = await readRecord(recordPath!);
    expect(record.argv).toEqual(['--profile', 'sdk']);
    expect(record.profile).toBe('sdk');
    expect(record.patchPath).toBeNull();
    expect(record.cwd).toBe(realpathSync(cwd));
    expect(record.env).toMatchObject({
      DSH_HOME: dshHome,
      DSH_TELEMETRY_MODE: 'DISABLED',
      hasPermissionMode: false,
      gatewayToken: null,
      gatewayApiKey: null,
      gatewaySessionId: null,
      deepseekApiKey: 'user-deepseek-key',
    });
    expect(record.initialize).toEqual({
      cwd,
      approvalRequests: true,
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      reasoningEffort: 'high',
    });
    expect(record.initialize).not.toHaveProperty('maxTokens');
    await session.close();
    await harness.close();
  });

  it('passes --patch and gateway env vars only for a gateway route while routing is active', async () => {
    const dir = await tempDir();
    const patchPath = join(dir, 'deepseek-gateway.patch.yml');
    const patchContent = '- insert:\n    - id: llm-pi-ai-chatroom-gateway\n';
    await fs.writeFile(patchPath, patchContent);
    setActiveAIGatewayRouting(ROUTING, undefined, [], { patchPath, models: [GATEWAY_DEFINITION] });

    const { harness, cwd, dshHome, recordPath } = await createHarness();
    const session = await harness.newSession({
      model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash[thinking=max]',
    });

    const record = await readRecord(recordPath!);
    expect(record.argv).toEqual(['--profile', 'sdk', '--patch', patchPath]);
    expect(record.patchText).toBe(patchContent);
    expect(record.env).toMatchObject({
      DSH_HOME: dshHome,
      DSH_TELEMETRY_MODE: 'DISABLED',
      hasPermissionMode: false,
      gatewayToken: ROUTING.token,
      gatewayApiKey: DEEPSEEK_GATEWAY_API_KEY_VALUE,
      gatewaySessionId: session.opencodeSessionId,
    });
    expect(record.initialize).toEqual({
      cwd,
      approvalRequests: true,
      provider: 'chatroom-local-ai-gateway',
      model: 'deepseek-v4.1-flash',
      reasoningEffort: 'max',
    });
    expect(record.initialize).not.toHaveProperty('maxTokens');
    expect(record.argv.join(' ')).not.toContain(ROUTING.token);
    await session.close();
    await harness.close();
  });

  it('passes main-room options to the child env, child args, request handler, and session callbacks', async () => {
    const dir = await tempDir();
    const patchPath = join(dir, 'deepseek-main-room.patch.yml');
    await fs.writeFile(patchPath, '- id: system-prompt\n');

    const settlements: DeepseekTurnSettlement[] = [];
    const childEnvs: NodeJS.ProcessEnv[] = [];
    const spawnProcess = ((command: string, args: readonly string[], options: object) => {
      childEnvs.push((options as { env?: NodeJS.ProcessEnv }).env ?? {});
      return nodeSpawn(command, args as string[], options as never);
    }) as typeof nodeSpawn;
    const clients: DeepseekRpcClient[] = [];
    let probe: Promise<unknown> | undefined;
    const onClient = vi.fn((client: DeepseekRpcClient) => {
      clients.push(client);
      client.onRequest(async () => ({ outcome: 'allowed-once' }));
      probe = client.request('probe').catch((error: unknown) => error);
    });
    const { harness, recordPath } = await createHarness({
      spawnProcess,
      extraPatchPaths: [patchPath],
      permissionMode: 'workspace-write',
      onClient,
      sessionCallbacks: { onTurnSettled: (settlement) => settlements.push(settlement) },
    });

    const session = await harness.newSession({ model: 'deepseek-official/deepseek-flash' });
    expect(onClient).toHaveBeenCalledTimes(1);
    expect(clients).toHaveLength(1);
    // onClient runs before client.start(), so a request probe reports not started.
    const probeResult = await probe;
    expect((probeResult as Error).message).toBe('DeepSeek transport has not been started');
    expect(childEnvs[0]?.DSH_PERMISSION_MODE).toBe('workspace-write');

    const record = await readRecord(recordPath!);
    expect(record.argv).toEqual(['--profile', 'sdk', '--patch', patchPath]);
    expect(record.env.hasPermissionMode).toBe(true);
    expect(record.initialize).toEqual({
      cwd: expect.any(String),
      approvalRequests: true,
      provider: 'deepseek-official',
      model: 'deepseek-flash',
    });
    expect(session.pid).toEqual(expect.any(Number));

    const idle = new Promise<void>((resolve) => {
      session.onEvent((event) => {
        if (event.type === 'session.idle') resolve();
      });
    });
    await session.startPrompt({ agent: 'planner', parts: [{ type: 'text', text: 'hello' }] });
    await idle;
    expect(settlements).toEqual([{ status: 'completed', reasonKind: 'completed' }]);

    await session.close();
    await harness.close();
  });

  it('refuses a gateway selection before spawn when routing is absent, disabled, or catalog is empty', async () => {
    const cases: { setup: () => void; message: string }[] = [
      {
        setup: () => {
          setActiveAIGatewayRouting(undefined);
          setActiveAIGatewayAvailability({ ready: true, enabled: false });
        },
        message:
          'AI Gateway is disabled because no connection is configured. Add a connection in the AI Gateway app to run model chatroom-local-ai-gateway/deepseek-v4.1-flash.',
      },
      {
        setup: () => {
          setActiveAIGatewayRouting(undefined);
          setActiveAIGatewayAvailability({ ready: false, enabled: false });
        },
        message:
          'AI Gateway is unavailable, so model chatroom-local-ai-gateway/deepseek-v4.1-flash cannot run. Start the AI Gateway in the daemon and try again.',
      },
      {
        setup: () => {
          setActiveAIGatewayRouting(ROUTING, undefined, [], { models: [] });
        },
        message:
          'AI Gateway model catalog is unavailable, so model chatroom-local-ai-gateway/deepseek-v4.1-flash cannot run. Retry when the DeepSeek gateway model definitions are available.',
      },
    ];
    for (const testCase of cases) {
      testCase.setup();
      const spawnSpy = vi.fn();
      const { harness } = await createHarness({
        spawnProcess: spawnSpy as unknown as typeof nodeSpawn,
      });
      await expect(
        harness.newSession({ model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash' })
      ).rejects.toThrow(testCase.message);
      expect(spawnSpy).not.toHaveBeenCalled();
      await harness.close();
    }
  });

  it('rejects invalid variants, unknown models, and unsupported efforts before spawn', async () => {
    const spawnSpy = vi.fn();
    const { harness } = await createHarness({
      spawnProcess: spawnSpy as unknown as typeof nodeSpawn,
    });

    setActiveAIGatewayRouting(ROUTING, undefined, [], {
      models: [{ id: 'limited', name: 'Limited', reasoningEfforts: { off: null, low: 'low' } }],
    });
    await expect(
      harness.newSession({ model: 'deepseek-official/deepseek-flash[thinking=bogus]' })
    ).rejects.toThrow();
    await expect(harness.newSession({ model: 'opencode-go/deepseek-flash' })).rejects.toThrow(
      /Unsupported DeepSeek provider/
    );
    await expect(
      harness.newSession({ model: 'chatroom-local-ai-gateway/unknown-model' })
    ).rejects.toThrow(/not available/);
    await expect(
      harness.newSession({ model: 'chatroom-local-ai-gateway/limited[thinking=max]' })
    ).rejects.toThrow(/does not support reasoning effort/);
    expect(spawnSpy).not.toHaveBeenCalled();
    await harness.close();
  });

  it('spawns a separate process for each session, including the same model', async () => {
    const spawnCalls: string[] = [];
    const spawnProcess = ((command: string, args: readonly string[], options: object) => {
      spawnCalls.push(args.join(' '));
      return nodeSpawn(command, args as string[], options as never);
    }) as typeof nodeSpawn;
    const { harness } = await createHarness({ useRecord: false, spawnProcess });

    const first = await harness.newSession({ model: 'deepseek-official/deepseek-flash' });
    const second = await harness.newSession({ model: 'deepseek-official/deepseek-flash' });
    const third = await harness.newSession({ model: 'deepseek-official/deepseek-v4-pro' });
    expect(spawnCalls).toHaveLength(3);
    expect(first).not.toBe(second);
    expect(first.opencodeSessionId).not.toBe(second.opencodeSessionId);
    expect(third.opencodeSessionId).not.toBe(first.opencodeSessionId);
    await harness.close();
  });
});

describe('DeepseekSdkHarness resumeSession', () => {
  it('returns the existing live session without respawning', async () => {
    const { harness } = await createHarness({ useRecord: false });
    const session = await harness.newSession({
      model: 'deepseek-official/deepseek-flash',
      harnessSessionId: 'live-1' as HarnessSessionId,
    });
    const resumed = await harness.resumeSession('live-1' as OpenCodeSessionId, {
      model: 'deepseek-official/deepseek-flash',
    });
    expect(resumed).toBe(session);
    await harness.close();
  });

  it('requires a model when the session is not open', async () => {
    const spawnSpy = vi.fn();
    const { harness } = await createHarness({
      spawnProcess: spawnSpy as unknown as typeof nodeSpawn,
    });
    await expect(harness.resumeSession('some-session' as OpenCodeSessionId)).rejects.toThrow(
      'DeepSeek resume requires a model (deepseek-sdk resumeSession)'
    );
    expect(spawnSpy).not.toHaveBeenCalled();
    await harness.close();
  });

  it('uses the resumed session id as the gateway session env for a gateway route', async () => {
    const dir = await tempDir();
    const patchPath = join(dir, 'deepseek-gateway.patch.yml');
    await fs.writeFile(patchPath, '- insert:\n    - id: llm-pi-ai-chatroom-gateway\n');
    setActiveAIGatewayRouting(ROUTING, undefined, [], { patchPath, models: [GATEWAY_DEFINITION] });

    const { harness, recordPath } = await createHarness();
    const resumed = await harness.resumeSession('resumable-gateway-1' as OpenCodeSessionId, {
      model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
    });

    const record = await readRecord(recordPath!);
    expect(record.resumes).toEqual([{ sessionId: 'resumable-gateway-1' }]);
    expect(record.env.gatewaySessionId).toBe('resumable-gateway-1');
    expect(resumed.opencodeSessionId).toBe('resumable-gateway-1');
    await harness.close();
  });

  it('initializes the route and calls session/resume', async () => {
    const { harness, recordPath, cwd } = await createHarness();
    const resumed = await harness.resumeSession('resumable-1' as OpenCodeSessionId, {
      model: 'deepseek-official/deepseek-v4-pro[thinking=low]',
    });
    expect(resumed.opencodeSessionId).toBe('resumable-1');
    expect(resumed.sessionTitle).toBe('');
    const record = await readRecord(recordPath!);
    expect(record.resumes).toEqual([{ sessionId: 'resumable-1' }]);
    expect(record.initialize).toEqual({
      cwd,
      approvalRequests: true,
      provider: 'deepseek-official',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'low',
    });
    await harness.close();
  });

  it('passes permissionMode to session/resume and forwards session callbacks on resume', async () => {
    const settlements: DeepseekTurnSettlement[] = [];
    const { harness, recordPath } = await createHarness({
      permissionMode: 'workspace-write',
      sessionCallbacks: { onTurnSettled: (settlement) => settlements.push(settlement) },
    });
    const resumed = await harness.resumeSession('resumable-main' as OpenCodeSessionId, {
      model: 'deepseek-official/deepseek-flash',
    });
    const record = await readRecord(recordPath!);
    expect(record.resumes).toEqual([
      { sessionId: 'resumable-main', permissionMode: 'workspace-write' },
    ]);

    const idle = new Promise<void>((resolve) => {
      resumed.onEvent((event) => {
        if (event.type === 'session.idle') resolve();
      });
    });
    await resumed.startPrompt({ agent: 'planner', parts: [{ type: 'text', text: 'resumed' }] });
    await idle;
    expect(settlements).toEqual([{ status: 'completed', reasonKind: 'completed' }]);
    await harness.close();
  });

  it.each(['missing-1', 'occupied-1'])(
    'propagates the session id and shuts down the new process when resume fails for %s',
    async (sessionId) => {
      const { harness, recordPath } = await createHarness();
      await expect(
        harness.resumeSession(sessionId as OpenCodeSessionId, {
          model: 'deepseek-official/deepseek-flash',
        })
      ).rejects.toThrow(`DeepSeek session ${sessionId} could not be resumed:`);
      const record = await readRecord(recordPath!);
      expect(record.resumes).toEqual([{ sessionId }]);
      expect(record.prompts).toEqual([]);
      expect(record.shutdown).toBe(true);
      await harness.close();
    }
  );
});

describe('DeepseekSdkHarness close and start guard', () => {
  it('closes every open session process, is idempotent, and refuses new sessions after close', async () => {
    const children: ReturnType<typeof nodeSpawn>[] = [];
    const spawnProcess = ((command: string, args: readonly string[], options: object) => {
      const child = nodeSpawn(command, args as string[], options as never);
      children.push(child);
      return child;
    }) as typeof nodeSpawn;
    const { harness } = await createHarness({ useRecord: false, spawnProcess });

    await harness.newSession({ model: 'deepseek-official/deepseek-flash' });
    await harness.newSession({ model: 'deepseek-official/deepseek-v4-pro' });
    expect(children).toHaveLength(2);

    await harness.close();
    await harness.close();
    expect(harness.isAlive()).toBe(false);
    for (const child of children) {
      expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
    }
    await expect(harness.newSession({ model: 'deepseek-official/deepseek-flash' })).rejects.toThrow(
      'Harness is closed'
    );
    expect(children).toHaveLength(2);
  });

  it('throws deepseek-sdk unavailable with the apply remedy when dsh is missing or the wrong version', async () => {
    process.env.PATH = '/usr/bin:/bin';
    const dir = await tempDir();
    const baseConfig = {
      harnessName: 'deepseek-sdk' as const,
      workingDir: dir,
      workspaceId: 'ws-1',
      resolvedConvexUrl: 'http://127.0.0.1:3210',
    };
    await expect(
      startDeepseekSdkHarnessWithDeps(baseConfig, {
        machineId: 'machine-guard',
        homeDir: dir,
        baseEnv: {},
      })
    ).rejects.toThrow('deepseek-sdk unavailable: no dsh launcher was found on PATH.');

    const binDir = await tempDir();
    const dshScript = join(binDir, 'dsh');
    await fs.writeFile(dshScript, "#!/bin/sh\nprintf '0.2.0\\n'\n", { mode: 0o755 });
    process.env.PATH = `${binDir}:${originalPath}`;
    await expect(
      startDeepseekSdkHarnessWithDeps(baseConfig, {
        machineId: 'machine-guard',
        homeDir: dir,
        baseEnv: {},
      })
    ).rejects.toThrow(/deepseek-sdk unavailable: .*0\.2\.0/);
  });

  it('starts with an installed pinned dsh and creates the managed DSH_HOME', async () => {
    const binDir = await tempDir();
    const dshScript = join(binDir, 'dsh');
    await fs.writeFile(dshScript, "#!/bin/sh\nprintf '0.3.0-rc.4\\n'\n", { mode: 0o755 });
    process.env.PATH = `${binDir}:${originalPath}`;
    const homeDir = await tempDir();
    const workDir = await tempDir();

    const harness = await startDeepseekSdkHarnessWithDeps(
      {
        harnessName: 'deepseek-sdk' as const,
        workingDir: workDir,
        workspaceId: 'ws-1',
        resolvedConvexUrl: 'http://127.0.0.1:3210',
      },
      { machineId: 'machine-start', homeDir, baseEnv: {} }
    );
    expect(harness.isAlive()).toBe(true);
    const dshHome = join(homeDir, '.chatroom', 'daemon', 'machine-start', 'deepseek-home');
    expect((await fs.stat(dshHome)).mode & 0o777).toBe(0o700);
    await harness.close();
  });
});
