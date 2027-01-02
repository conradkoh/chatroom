import * as fs from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage, Server, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';

import {
  getActiveAIGatewayDeepseekModels,
  getActiveAIGatewayDeepseekPatchPath,
  getActiveAIGatewayOpencodeModels,
  getActiveAIGatewayRouting,
  setActiveAIGatewayRouting,
} from '../../infrastructure/local/harness/gateway-routing/active-routing.js';
import { getActiveAIGatewayAvailability, setActiveAIGatewayAvailability } from '../index.js';
import { createAIGateway } from './ai-gateway-runtime.js';
import type { AIGatewayRuntime } from './ai-gateway-runtime.js';
import type { DeepseekGatewayModelDefinition } from '../../infrastructure/local/harness/gateway-routing/deepseek-routing.js';
import {
  getActivePiModelRuntimeOptions,
  type PiGatewayModelDefinition,
} from '../../infrastructure/local/harness/gateway-routing/pi-routing.js';
import { assertGatewayModelSelection } from '../../infrastructure/local/harness/gateway-routing/selection.js';
import type { OpencodeProviderModel } from '../../infrastructure/local/harness/services/opencode-sdk/opencode-model-catalog.js';
import { importBundledPiSdk } from '../../infrastructure/local/harness/services/pi-sdk/pi-sdk-package.js';
import {
  aiGatewayConfigPath,
  aiGatewayDeepseekPatchPath,
  aiGatewayDir,
  aiGatewayPiModelsPath,
  aiGatewayTokenPath,
} from '../config/paths.js';
import type { AIGatewayPushEvent } from '../types.js';

const RAW_DEEPSEEK: OpencodeProviderModel = {
  id: 'deepseek-v4.1-flash',
  modelID: 'deepseek-v4.1-flash',
  providerID: 'opencode-go',
  name: 'DeepSeek V4.1 Flash',
  variants: [{ id: 'max' }, { id: 'high' }],
};

const RAW_GPT: OpencodeProviderModel = {
  id: 'gpt-5.6-luna',
  modelID: 'gpt-5.6-luna',
  providerID: 'opencode-go',
  name: 'GPT 5.6 Luna',
  variants: [],
};

const RAW_MUSE: OpencodeProviderModel = {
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

const BUNDLED_WITHOUT_MUSE: PiGatewayModelDefinition[] = [
  {
    id: 'deepseek-v4.1-flash',
    name: 'DeepSeek V4.1 Flash',
    api: 'openai-completions',
    reasoning: true,
  },
];

interface WrittenPiModelsFile {
  providers: Record<string, { models?: PiGatewayModelDefinition[] }>;
}

async function readPiModels(path: string): Promise<WrittenPiModelsFile> {
  return JSON.parse(await fs.readFile(path, 'utf8')) as WrittenPiModelsFile;
}

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
  setActiveAIGatewayRouting(undefined);
  setActiveAIGatewayAvailability({ ready: false, enabled: false });
});

async function tempHome(): Promise<string> {
  const home = await fs.mkdtemp(join(tmpdir(), 'ai-gateway-runtime-test-'));
  cleanups.push(async () => {
    await fs.rm(home, { recursive: true, force: true });
  });
  return home;
}

interface RecordedFixtureRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

type FixtureHandler = (req: RecordedFixtureRequest, res: ServerResponse) => void | Promise<void>;

async function startFixture(
  handler?: FixtureHandler
): Promise<{ server: Server; url: string; port: number; requests: RecordedFixtureRequest[] }> {
  const requests: RecordedFixtureRequest[] = [];
  const defaultHandler: FixtureHandler = (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  };
  const activeHandler = handler ?? defaultHandler;
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const recorded: RecordedFixtureRequest = {
      method: req.method ?? '',
      url: req.url ?? '',
      headers: req.headers,
      body: Buffer.concat(chunks).toString('utf8'),
    };
    requests.push(recorded);
    try {
      await activeHandler(recorded, res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end('fixture error');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fixture port failed');
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      })
  );
  return { server, url: `http://127.0.0.1:${address.port}`, port: address.port, requests };
}

function postRuntimeProxy(
  port: number,
  body: Record<string, unknown>,
  token: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }> {
  const payload = Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/v1/chat/completions',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-chatroom-gateway-token': token,
          ...headers,
          'content-length': String(payload.length),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      }
    );
    req.on('error', reject);
    req.end(payload);
  });
}

async function waitForCondition(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function trackRuntime(runtime: AIGatewayRuntime): AIGatewayRuntime {
  cleanups.push(async () => {
    await runtime.stop();
  });
  return runtime;
}

describe('createAIGateway lifecycle', () => {
  it('starts on loopback, writes token and Pi models files with user-only permissions, and stops cleanly', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const runtime = trackRuntime(
      createAIGateway({
        machineId: 'machine-life',
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: () => undefined,
        fetchRawModelCatalog: async () => [RAW_DEEPSEEK],
      })
    );

    const events: AIGatewayPushEvent[] = [];
    runtime.subscribe((event) => events.push(event));
    expect(runtime.getStatus()).toEqual({ state: 'stopped' });
    expect(runtime.getRouting()).toBeUndefined();

    await runtime.start();
    expect(runtime.getOpencodeModels()).toEqual([RAW_DEEPSEEK]);
    const status = runtime.getStatus();
    expect(status.state).toBe('ready');
    if (status.state !== 'ready') return;
    expect(status.port).toBeGreaterThan(0);
    expect(runtime.getRouting()).toBeUndefined();
    expect(getActiveAIGatewayRouting()).toBeUndefined();
    expect(getActiveAIGatewayAvailability()).toEqual({ ready: true, enabled: false });
    expect(getActivePiModelRuntimeOptions()).toBeUndefined();
    expect(runtime.getSnapshot().enabled).toBe(false);
    expect(events.some((event) => event.name === 'aiGateway.gatewayStatus')).toBe(true);

    const tokenPath = aiGatewayTokenPath('machine-life', home);
    expect((await fs.stat(tokenPath)).mode & 0o777).toBe(0o600);
    expect((await fs.stat(dirname(tokenPath))).mode & 0o777).toBe(0o700);
    const initialToken = (await fs.readFile(tokenPath, 'utf8')).trim();
    expect(initialToken.length).toBeGreaterThan(0);

    const piModelsPath = aiGatewayPiModelsPath('machine-life', home);
    expect(runtime.getPiModelsPath()).toBe(piModelsPath);
    expect((await fs.stat(piModelsPath)).mode & 0o777).toBe(0o600);
    const piModels = JSON.parse(await fs.readFile(piModelsPath, 'utf8')) as {
      providers: Record<
        string,
        {
          baseUrl?: string;
          apiKey?: string;
          headers?: Record<string, string>;
          compat?: unknown;
          models?: unknown[];
        }
      >;
    };
    expect(piModels.providers['opencode-go']).toBeUndefined();
    const gatewayProvider = piModels.providers['chatroom-local-ai-gateway'];
    expect(gatewayProvider?.baseUrl).toBe(`http://127.0.0.1:${status.port}`);
    expect(gatewayProvider?.apiKey).toBe('chatroom-local-ai-gateway');
    expect(gatewayProvider?.headers?.['x-chatroom-gateway-token']).toBe(initialToken);
    expect(gatewayProvider?.compat).toEqual({
      sendSessionAffinityHeaders: true,
      sessionAffinityFormat: 'openai',
      promptCacheKeyMode: 'enabled',
    });
    expect(gatewayProvider?.models?.length).toBeGreaterThan(0);

    // Repeated start is idempotent while ready.
    await runtime.start();
    expect(runtime.getRouting()).toBeUndefined();

    // A first connection activates routing and the Pi runtime options live.
    await runtime.createConnection({ label: 'Primary', apiKey: 'key-life-1111' });
    const routing = runtime.getRouting();
    expect(routing).toEqual({ baseUrl: `http://127.0.0.1:${status.port}`, token: initialToken });
    expect(getActiveAIGatewayRouting()).toEqual(routing);
    expect(getActiveAIGatewayOpencodeModels()).toEqual([RAW_DEEPSEEK]);
    expect(getActiveAIGatewayAvailability()).toEqual({ ready: true, enabled: true });
    expect(getActivePiModelRuntimeOptions()).toEqual({ modelsPath: piModelsPath });
    expect(runtime.getSnapshot().enabled).toBe(true);

    await runtime.stop();
    expect(getActiveAIGatewayRouting()).toBeUndefined();
    expect(getActiveAIGatewayAvailability()).toEqual({ ready: false, enabled: false });
    expect(getActivePiModelRuntimeOptions()).toBeUndefined();
    expect(runtime.getStatus()).toEqual({ state: 'stopped' });
    expect(runtime.getRouting()).toBeUndefined();
    await runtime.stop();

    const portClosed = await new Promise<boolean>((resolve) => {
      import('node:http').then(({ request }) => {
        const client = request(
          { host: '127.0.0.1', port: status.port, path: '/', method: 'GET' },
          () => resolve(false)
        );
        client.on('error', () => resolve(true));
        client.end();
      });
    });
    expect(portClosed).toBe(true);

    // A restart rotates the token, overwrites a stale file atomically, and preserves config.
    const firstToken = initialToken;
    await fs.writeFile(tokenPath, 'stale-token-value', { mode: 0o644 });
    await fs.chmod(tokenPath, 0o644);
    await fs.chmod(dirname(tokenPath), 0o755);
    expect((await fs.stat(tokenPath)).mode & 0o777).toBe(0o644);
    expect((await fs.stat(dirname(tokenPath))).mode & 0o777).toBe(0o755);
    await runtime.start();
    const restarted = runtime.getRouting();
    expect(restarted).toEqual({ baseUrl: expect.any(String), token: expect.any(String) });
    expect(restarted?.token).not.toBe(firstToken);
    expect(restarted?.token).not.toBe('stale-token-value');
    expect((await fs.stat(tokenPath)).mode & 0o777).toBe(0o600);
    expect((await fs.stat(dirname(tokenPath))).mode & 0o777).toBe(0o700);
    expect((await fs.readFile(tokenPath, 'utf8')).trim()).toBe(restarted?.token);
    const restartedPiModels = JSON.parse(await fs.readFile(piModelsPath, 'utf8')) as {
      providers: Record<string, { headers?: Record<string, string> }>;
    };
    expect(restartedPiModels.providers['chatroom-local-ai-gateway']?.headers).toEqual({
      'x-chatroom-gateway-token': restarted?.token,
    });
    expect(getActiveAIGatewayRouting()).toEqual(restarted);
    expect(runtime.getSnapshot().connections).toHaveLength(1);
  });

  it('keeps a different active routing when stopped', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const runtime = trackRuntime(
      createAIGateway({
        machineId: 'machine-owned-routing',
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: () => undefined,
        fetchRawModelCatalog: async () => [RAW_DEEPSEEK],
      })
    );
    cleanups.push(async () => {
      setActiveAIGatewayRouting(undefined);
    });

    await runtime.start();
    await runtime.createConnection({ label: 'Primary', apiKey: 'key-owned-1111' });
    const ownRouting = runtime.getRouting();
    if (!ownRouting) throw new Error('expected ready routing');
    setActiveAIGatewayRouting(ownRouting, runtime.getPiModelsPath(), runtime.getOpencodeModels());

    const foreignRouting = { baseUrl: 'http://127.0.0.1:59999', token: 'foreign-token' };
    setActiveAIGatewayRouting(foreignRouting);
    await runtime.stop();

    expect(getActiveAIGatewayRouting()).toEqual(foreignRouting);
    expect(getActiveAIGatewayAvailability()).toEqual({ ready: false, enabled: false });
  });

  it('starts enabled from an existing version 1 config with a saved connection', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const configPath = aiGatewayConfigPath('machine-existing', home);
    await fs.mkdir(aiGatewayDir('machine-existing', home), { recursive: true, mode: 0o700 });
    await fs.writeFile(
      configPath,
      JSON.stringify({
        version: 1,
        connections: [
          {
            id: 'existing-1',
            label: 'Existing',
            apiKey: 'key-existing-1234',
            enabled: true,
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        precedence: { 'deepseek-v4.1-flash': ['existing-1'] },
      }),
      { mode: 0o600 }
    );
    const runtime = trackRuntime(
      createAIGateway({
        machineId: 'machine-existing',
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: () => undefined,
        fetchRawModelCatalog: async () => [RAW_DEEPSEEK],
      })
    );

    await runtime.start();
    const status = runtime.getStatus();
    if (status.state !== 'ready') throw new Error('expected ready gateway');
    const snapshot = runtime.getSnapshot();
    expect(snapshot.enabled).toBe(true);
    expect(snapshot.connections.map((entry) => entry.label)).toEqual(['Existing']);
    const existingRouting = runtime.getRouting();
    expect(existingRouting).toEqual({
      baseUrl: `http://127.0.0.1:${status.port}`,
      token: expect.any(String),
    });
    expect(getActiveAIGatewayRouting()).toEqual(existingRouting);
    expect(getActiveAIGatewayAvailability()).toEqual({ ready: true, enabled: true });
    expect(getActivePiModelRuntimeOptions()).toEqual({ modelsPath: runtime.getPiModelsPath() });

    const stored = JSON.parse(await fs.readFile(configPath, 'utf8')) as {
      version: number;
      connections: unknown[];
      precedence: Record<string, string[]>;
    };
    expect(stored.version).toBe(1);
    expect(stored.connections).toHaveLength(1);
    expect(stored.precedence['deepseek-v4.1-flash']).toEqual(['existing-1']);
  });

  it('activates live on the first connection and deactivates live on the last delete', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const runtime = trackRuntime(
      createAIGateway({
        machineId: 'machine-toggle',
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: () => undefined,
        fetchRawModelCatalog: async () => [RAW_DEEPSEEK],
      })
    );
    await runtime.start();
    const status = runtime.getStatus();
    if (status.state !== 'ready') throw new Error('expected ready gateway');
    expect(runtime.getRouting()).toBeUndefined();

    const activeWhenConfigChanged: boolean[] = [];
    runtime.subscribe((event) => {
      if (event.name === 'aiGateway.configChanged') {
        activeWhenConfigChanged.push(getActiveAIGatewayRouting() !== undefined);
      }
    });

    const created = await runtime.createConnection({
      label: 'Primary',
      apiKey: 'key-toggle-1111',
    });
    expect(activeWhenConfigChanged).toEqual([true]);
    const expectedRouting = runtime.getRouting();
    expect(expectedRouting).toEqual({
      baseUrl: `http://127.0.0.1:${status.port}`,
      token: expect.any(String),
    });
    expect(getActiveAIGatewayRouting()).toEqual(expectedRouting);
    expect(getActiveAIGatewayAvailability()).toEqual({ ready: true, enabled: true });
    expect(getActivePiModelRuntimeOptions()).toEqual({ modelsPath: runtime.getPiModelsPath() });
    expect(runtime.getSnapshot().enabled).toBe(true);

    await runtime.deleteConnection({ id: created.id });
    expect(activeWhenConfigChanged).toEqual([true, false]);
    expect(runtime.getRouting()).toBeUndefined();
    expect(getActiveAIGatewayRouting()).toBeUndefined();
    expect(getActiveAIGatewayAvailability()).toEqual({ ready: true, enabled: false });
    expect(getActivePiModelRuntimeOptions()).toBeUndefined();
    expect(runtime.getSnapshot().enabled).toBe(false);
  });

  it('resets traffic and counters on stop and restart while keeping config', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const runtime = trackRuntime(
      createAIGateway({
        machineId: 'machine-traffic-reset',
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: () => undefined,
        fetchRawModelCatalog: async () => [RAW_DEEPSEEK],
      })
    );
    await runtime.start();
    const connection = await runtime.createConnection({
      label: 'Primary',
      apiKey: 'key-traffic-reset-1111',
    });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [connection.id],
    });
    const status = runtime.getStatus();
    if (status.state !== 'ready') throw new Error('expected ready gateway');

    const { request } = await import('node:http');
    await new Promise<void>((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port: status.port,
          path: '/v1/chat/completions',
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-chatroom-gateway-token': runtime.getRouting()?.token ?? '',
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve());
        }
      );
      req.on('error', reject);
      req.end(JSON.stringify({ model: 'deepseek-v4.1-flash', messages: [] }));
    });

    const beforeRestart = runtime.getSnapshot().traffic;
    expect(beforeRestart.summary).toEqual({
      total: 1,
      firstAttemptSuccess: 1,
      failoverSuccess: 0,
      failed: 0,
    });
    expect(beforeRestart.recent).toHaveLength(1);

    await runtime.stop();
    await runtime.start();
    expect(runtime.getSnapshot().enabled).toBe(true);
    expect(runtime.getSnapshot().traffic).toEqual({
      summary: { total: 0, firstAttemptSuccess: 0, failoverSuccess: 0, failed: 0 },
      recent: [],
    });
  });

  it('keeps enabled and published while every saved connection is disabled', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const runtime = trackRuntime(
      createAIGateway({
        machineId: 'machine-disabled-connections',
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: () => undefined,
        fetchRawModelCatalog: async () => [RAW_DEEPSEEK],
      })
    );
    await runtime.start();
    const status = runtime.getStatus();
    if (status.state !== 'ready') throw new Error('expected ready gateway');

    const first = await runtime.createConnection({ label: 'A', apiKey: 'key-a-1111' });
    const second = await runtime.createConnection({ label: 'B', apiKey: 'key-b-2222' });
    await runtime.setConnectionEnabled({ id: first.id, enabled: false });
    await runtime.setConnectionEnabled({ id: second.id, enabled: false });

    expect(runtime.getSnapshot().enabled).toBe(true);
    const expectedRouting = runtime.getRouting();
    expect(expectedRouting).toEqual({
      baseUrl: `http://127.0.0.1:${status.port}`,
      token: expect.any(String),
    });
    expect(getActiveAIGatewayRouting()).toEqual(expectedRouting);
    expect(getActiveAIGatewayAvailability()).toEqual({ ready: true, enabled: true });
    expect(getActivePiModelRuntimeOptions()).toEqual({ modelsPath: runtime.getPiModelsPath() });
  });

  it('records a sanitized error state and rejects when the bind fails', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', () => resolve()));
    const address = blocker.address();
    if (!address || typeof address === 'string') throw new Error('blocker port failed');
    const occupiedPort = address.port;
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          blocker.close(() => resolve());
          blocker.closeAllConnections?.();
        })
    );

    const runtime = trackRuntime(
      createAIGateway({
        machineId: 'machine-bind',
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: occupiedPort,
        log: () => undefined,
        fetchRawModelCatalog: async () => [RAW_DEEPSEEK],
      })
    );
    const error = await runtime.start().then(
      () => new Error('expected start to reject'),
      (err: unknown) => (err instanceof Error ? err : new Error(String(err)))
    );
    expect(error.message).toContain('EADDRINUSE');
    const status = runtime.getStatus();
    expect(status.state).toBe('error');
    if (status.state !== 'error') return;
    expect(status.message).toBe(error.message);
    expect(status.message).not.toMatch(/token/i);
    expect(runtime.getRouting()).toBeUndefined();
    expect(getActiveAIGatewayRouting()).toBeUndefined();
    expect(getActiveAIGatewayAvailability()).toEqual({ ready: false, enabled: false });
    await expect(runtime.stop()).resolves.toBeUndefined();
    expect(runtime.getStatus()).toEqual({ state: 'stopped' });
  });

  it('redacts the rotated gateway token from a start failure', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const tokenPath = aiGatewayTokenPath('machine-token-redact', home);
    const logs: string[] = [];
    const runtime = trackRuntime(
      createAIGateway({
        machineId: 'machine-token-redact',
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: (line) => logs.push(line),
        fetchRawModelCatalog: async () => [RAW_DEEPSEEK],
        loadPiGatewayModelDefinitions: async () => {
          const rotated = (await fs.readFile(tokenPath, 'utf8')).trim();
          throw new Error(`start exploded with ${rotated}`);
        },
      })
    );

    const error = await runtime.start().then(
      () => new Error('expected start to reject'),
      (err: unknown) => (err instanceof Error ? err : new Error(String(err)))
    );
    const token = (await fs.readFile(tokenPath, 'utf8')).trim();
    expect(token.length).toBeGreaterThan(0);
    expect(error.message).toBe('start exploded with [redacted]');
    expect(error.message).not.toContain(token);
    expect(runtime.getStatus()).toEqual({
      state: 'error',
      message: 'start exploded with [redacted]',
    });
    expect(logs.join('\n')).toContain('start exploded with [redacted]');
    expect(logs.join('\n')).not.toContain(token);
    expect(runtime.getRouting()).toBeUndefined();
    expect(getActiveAIGatewayRouting()).toBeUndefined();
    expect(getActiveAIGatewayAvailability()).toEqual({ ready: false, enabled: false });
    await expect(runtime.stop()).resolves.toBeUndefined();
  });

  it('rejects start when Pi gateway model definitions are unavailable', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const runtime = trackRuntime(
      createAIGateway({
        machineId: 'machine-no-pi-models',
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: () => undefined,
        fetchRawModelCatalog: async () => [],
        loadPiGatewayModelDefinitions: async () => [],
      })
    );

    const error = await runtime.start().then(
      () => new Error('expected start to reject'),
      (err: unknown) => (err instanceof Error ? err : new Error(String(err)))
    );
    expect(error.message).toBe('AI Gateway Pi model definitions are unavailable');
    expect(runtime.getStatus()).toEqual({
      state: 'error',
      message: 'AI Gateway Pi model definitions are unavailable',
    });
    expect(runtime.getRouting()).toBeUndefined();
    expect(getActiveAIGatewayAvailability()).toEqual({ ready: false, enabled: false });
    await expect(fs.access(runtime.getPiModelsPath())).rejects.toThrow();
    await expect(runtime.stop()).resolves.toBeUndefined();
  });

  it('writes live-only gateway models to pi-models.json so the real Pi runtime resolves them', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const runtime = trackRuntime(
      createAIGateway({
        machineId: 'machine-pi-live',
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: () => undefined,
        fetchRawModelCatalog: async () => [RAW_DEEPSEEK, RAW_MUSE],
        loadPiGatewayModelDefinitions: async () => BUNDLED_WITHOUT_MUSE,
      })
    );

    await runtime.start();
    const piModelsPath = runtime.getPiModelsPath();
    const written = await readPiModels(piModelsPath);
    expect(written.providers['chatroom-local-ai-gateway']?.models).toEqual([
      BUNDLED_WITHOUT_MUSE[0],
      {
        id: 'muse-ember-1.1',
        name: 'Muse Ember 1.1',
        api: 'openai-completions',
        reasoning: true,
        thinkingLevelMap: {
          off: null,
          minimal: 'minimal',
          low: 'low',
          medium: 'medium',
          high: 'high',
          xhigh: 'xhigh',
          max: 'max',
        },
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 1048576,
        maxTokens: 270000,
        compat: { supportsStore: false, supportsStrictMode: true, maxTokensField: 'max_tokens' },
      },
    ]);

    const agentDir = join(home, '.pi', 'agent');
    await fs.mkdir(agentDir, { recursive: true });
    const authPath = join(agentDir, 'auth.json');
    await fs.writeFile(
      authPath,
      JSON.stringify({ 'opencode-go': { type: 'api_key', key: 'test-pi-key' } }),
      { mode: 0o600 }
    );
    const sdk = await importBundledPiSdk();
    const modelRuntime = await sdk.ModelRuntime.create({ modelsPath: piModelsPath, authPath });

    const resolved = modelRuntime.getModel('chatroom-local-ai-gateway', 'muse-ember-1.1');
    expect(resolved).toBeDefined();
    expect(resolved?.provider).toBe('chatroom-local-ai-gateway');
    expect(resolved?.name).toBe('Muse Ember 1.1');
    expect(resolved?.reasoning).toBe(true);
    const available = await modelRuntime.getAvailable();
    expect(
      available.some(
        (entry) => entry.provider === 'chatroom-local-ai-gateway' && entry.id === 'muse-ember-1.1'
      )
    ).toBe(true);
  });

  it('falls back to bundled definitions at start when the live catalog is empty or fails', async () => {
    const bundled: PiGatewayModelDefinition[] = [
      { id: 'bundled-first', name: 'Bundled First', api: 'openai-completions' },
      { id: 'bundled-second', name: 'Bundled Second', api: 'openai-completions' },
    ];
    for (const [machineId, fetchRawModelCatalog] of [
      ['machine-pi-empty', async () => []],
      [
        'machine-pi-fail',
        async () => {
          throw new Error('catalog down');
        },
      ],
    ] as const) {
      const home = await tempHome();
      const fixture = await startFixture();
      const runtime = trackRuntime(
        createAIGateway({
          machineId,
          homeDir: home,
          upstreamBaseUrl: fixture.url,
          port: 0,
          log: () => undefined,
          fetchRawModelCatalog,
          loadPiGatewayModelDefinitions: async () => bundled,
        })
      );

      await runtime.start();
      expect(runtime.getStatus().state).toBe('ready');
      const written = await readPiModels(runtime.getPiModelsPath());
      expect(written.providers['chatroom-local-ai-gateway']?.models).toEqual(bundled);
    }
  });

  it('reports a corrupt config file as a sanitized start error', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const configPath = aiGatewayConfigPath('machine-corrupt', home);
    await fs.mkdir(aiGatewayDir('machine-corrupt', home), { recursive: true });
    await fs.writeFile(configPath, '{"version":1,"apiKey":"sk-corrupt-secret"');

    const runtime = trackRuntime(
      createAIGateway({
        machineId: 'machine-corrupt',
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: () => undefined,
        fetchRawModelCatalog: async () => [RAW_DEEPSEEK],
      })
    );
    const error = await runtime.start().then(
      () => new Error('expected start to reject'),
      (err: unknown) => (err instanceof Error ? err : new Error(String(err)))
    );
    expect(error.message).toContain('AI Gateway config file could not be parsed');
    expect(error.message).not.toContain('sk-corrupt-secret');
    expect(runtime.getStatus()).toEqual({
      state: 'error',
      message: 'AI Gateway config file could not be parsed',
    });
  });
});

describe('createAIGateway Pi catalog refresh', () => {
  it('refreshModelCatalog re-fetches the catalog, republishes routing, and rewrites pi-models.json', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    let rawCatalog: OpencodeProviderModel[] = [];
    const fetchRawModelCatalog = vi.fn(async () => rawCatalog);
    const runtime = trackRuntime(
      createAIGateway({
        machineId: 'machine-pi-refresh',
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: () => undefined,
        fetchRawModelCatalog,
        loadPiGatewayModelDefinitions: async () => [
          ...BUNDLED_WITHOUT_MUSE,
          { id: 'bundled-only', name: 'Bundled Only', api: 'openai-completions' },
        ],
      })
    );
    await runtime.start();
    await runtime.createConnection({ label: 'Primary', apiKey: 'key-pi-refresh-1111' });
    expect(fetchRawModelCatalog).toHaveBeenCalledTimes(1);
    const initial = await readPiModels(runtime.getPiModelsPath());
    expect(
      initial.providers['chatroom-local-ai-gateway']?.models?.map((model) => model.id)
    ).toEqual(['deepseek-v4.1-flash', 'bundled-only']);
    await runtime.listModels();
    await runtime.listModels();
    expect(fetchRawModelCatalog).toHaveBeenCalledTimes(1);

    rawCatalog = [RAW_DEEPSEEK, RAW_MUSE];
    await runtime.refreshModelCatalog();
    expect(fetchRawModelCatalog).toHaveBeenCalledTimes(2);
    expect(runtime.getOpencodeModels()).toEqual([RAW_DEEPSEEK, RAW_MUSE]);
    expect(getActiveAIGatewayOpencodeModels()).toEqual([RAW_DEEPSEEK, RAW_MUSE]);
    const listed = await runtime.listModels();
    expect(listed.models.map((group) => group.baseModel)).toEqual([
      'deepseek-v4.1-flash',
      'muse-ember-1.1',
    ]);
    expect(fetchRawModelCatalog).toHaveBeenCalledTimes(2);

    const written = await readPiModels(runtime.getPiModelsPath());
    const models = written.providers['chatroom-local-ai-gateway']?.models ?? [];
    expect(models.map((model) => model.id)).toEqual(['deepseek-v4.1-flash', 'muse-ember-1.1']);
    expect(models[0]).toEqual(BUNDLED_WITHOUT_MUSE[0]);
    expect(models[1]).toMatchObject({
      id: 'muse-ember-1.1',
      name: 'Muse Ember 1.1',
      api: 'openai-completions',
      contextWindow: 1048576,
      maxTokens: 270000,
    });

    const agentDir = join(home, '.pi', 'agent');
    await fs.mkdir(agentDir, { recursive: true });
    const authPath = join(agentDir, 'auth.json');
    await fs.writeFile(
      authPath,
      JSON.stringify({ 'opencode-go': { type: 'api_key', key: 'test-pi-key' } }),
      { mode: 0o600 }
    );
    const sdk = await importBundledPiSdk();
    const modelRuntime = await sdk.ModelRuntime.create({
      modelsPath: runtime.getPiModelsPath(),
      authPath,
    });
    expect(modelRuntime.getModel('chatroom-local-ai-gateway', 'muse-ember-1.1')).toBeDefined();
    expect(Boolean(modelRuntime.getModel('chatroom-local-ai-gateway', 'bundled-only'))).toBe(false);
  });

  it('clears the catalog cache on stop and resolves without writing when refreshed while stopped', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    let rawCatalog: OpencodeProviderModel[] = [RAW_DEEPSEEK];
    const fetchRawModelCatalog = vi.fn(async () => rawCatalog);
    const runtime = trackRuntime(
      createAIGateway({
        machineId: 'machine-pi-stop-cache',
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: () => undefined,
        fetchRawModelCatalog,
        loadPiGatewayModelDefinitions: async () => BUNDLED_WITHOUT_MUSE,
      })
    );
    await runtime.start();
    await runtime.listModels();
    expect(fetchRawModelCatalog).toHaveBeenCalledTimes(1);

    await runtime.stop();
    expect(runtime.getOpencodeModels()).toEqual([]);
    expect(fetchRawModelCatalog).toHaveBeenCalledTimes(1);

    const piModelsPath = runtime.getPiModelsPath();
    const before = await fs.readFile(piModelsPath, 'utf8');
    rawCatalog = [RAW_DEEPSEEK, RAW_MUSE];
    await expect(runtime.refreshModelCatalog()).resolves.toBeUndefined();
    expect(fetchRawModelCatalog).toHaveBeenCalledTimes(1);
    expect(await fs.readFile(piModelsPath, 'utf8')).toBe(before);

    await runtime.start();
    expect(fetchRawModelCatalog).toHaveBeenCalledTimes(2);
    expect(runtime.getOpencodeModels()).toEqual([RAW_DEEPSEEK, RAW_MUSE]);
    const written = await readPiModels(piModelsPath);
    expect(
      written.providers['chatroom-local-ai-gateway']?.models?.map((model) => model.id)
    ).toEqual(['deepseek-v4.1-flash', 'muse-ember-1.1']);
  });

  it('ignores a refresh that finishes after stop', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    let releaseRefresh: ((models: OpencodeProviderModel[]) => void) | undefined;
    let fetchCount = 0;
    const runtime = trackRuntime(
      createAIGateway({
        machineId: 'machine-pi-refresh-stop-race',
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: () => undefined,
        fetchRawModelCatalog: () => {
          fetchCount += 1;
          if (fetchCount === 1) return Promise.resolve([RAW_DEEPSEEK]);
          return new Promise<OpencodeProviderModel[]>((resolve) => {
            releaseRefresh = resolve;
          });
        },
        loadPiGatewayModelDefinitions: async () => BUNDLED_WITHOUT_MUSE,
      })
    );
    await runtime.start();
    const piModelsPath = runtime.getPiModelsPath();
    const before = await fs.readFile(piModelsPath, 'utf8');

    const refresh = runtime.refreshModelCatalog();
    expect(releaseRefresh).toBeTypeOf('function');
    await runtime.stop();
    releaseRefresh?.([RAW_DEEPSEEK, RAW_MUSE]);
    await expect(refresh).resolves.toBeUndefined();

    expect(runtime.getOpencodeModels()).toEqual([]);
    expect(await fs.readFile(piModelsPath, 'utf8')).toBe(before);
  });

  it('logs and keeps the previous file when refresh has no definitions', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const logs: string[] = [];
    let failCatalog = false;
    const runtime = trackRuntime(
      createAIGateway({
        machineId: 'machine-pi-refresh-empty',
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: (line) => logs.push(line),
        fetchRawModelCatalog: async () => {
          if (failCatalog) throw new Error('catalog down');
          return [RAW_MUSE];
        },
        loadPiGatewayModelDefinitions: async () => [],
      })
    );
    await runtime.start();
    const piModelsPath = runtime.getPiModelsPath();
    const before = await fs.readFile(piModelsPath, 'utf8');
    expect(before).toContain('muse-ember-1.1');

    failCatalog = true;
    await expect(runtime.refreshModelCatalog()).resolves.toBeUndefined();
    expect(await fs.readFile(piModelsPath, 'utf8')).toBe(before);
    expect(logs.join('\n')).toContain(
      '[ai-gateway] AI Gateway Pi model definitions are unavailable.'
    );
  });

  it('logs a bundled loader failure at refresh and still synthesizes the live definitions', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const logs: string[] = [];
    let bundledFails = false;
    let rawCatalog: OpencodeProviderModel[] = [RAW_MUSE];
    const runtime = trackRuntime(
      createAIGateway({
        machineId: 'machine-pi-refresh-bundled-fail',
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: (line) => logs.push(line),
        fetchRawModelCatalog: async () => rawCatalog,
        loadPiGatewayModelDefinitions: async () => {
          if (bundledFails) throw new Error('bundled down');
          return [];
        },
      })
    );
    await runtime.start();

    bundledFails = true;
    rawCatalog = [RAW_DEEPSEEK, RAW_MUSE];
    await expect(runtime.refreshModelCatalog()).resolves.toBeUndefined();
    expect(logs.join('\n')).toContain(
      '[ai-gateway] Pi gateway model definitions failed: bundled down'
    );
    const written = await readPiModels(runtime.getPiModelsPath());
    const models = written.providers['chatroom-local-ai-gateway']?.models ?? [];
    expect(models.map((model) => model.id)).toEqual(['deepseek-v4.1-flash', 'muse-ember-1.1']);
    expect(models[0]?.name).toBe('DeepSeek V4.1 Flash');
  });

  it('logs and resolves when the refresh cannot write the Pi models file', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const logs: string[] = [];
    const runtime = trackRuntime(
      createAIGateway({
        machineId: 'machine-pi-refresh-write-fail',
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: (line) => logs.push(line),
        fetchRawModelCatalog: async () => [RAW_MUSE],
        loadPiGatewayModelDefinitions: async () => [],
      })
    );
    await runtime.start();
    const piModelsPath = runtime.getPiModelsPath();
    await fs.rm(piModelsPath);
    await fs.mkdir(piModelsPath);

    await expect(runtime.refreshModelCatalog()).resolves.toBeUndefined();
    expect(logs.join('\n')).toContain('[ai-gateway] Pi gateway models file refresh failed:');
    expect((await fs.stat(piModelsPath)).isDirectory()).toBe(true);
  });
});

describe('createAIGateway models, snapshot, and mutations', () => {
  it('groups and caches the opencode-go catalog and reflects current precedence', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const fetchRawModelCatalog = vi.fn(async () => [
      RAW_DEEPSEEK,
      { id: 'gpt-4o', modelID: 'gpt-4o', providerID: 'openai', name: 'GPT-4o' },
      RAW_GPT,
    ]);
    const runtime = trackRuntime(
      createAIGateway({
        machineId: 'machine-models',
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: () => undefined,
        fetchRawModelCatalog,
      })
    );
    await runtime.start();
    const connection = await runtime.createConnection({
      label: 'Primary',
      apiKey: 'key-models-1111',
    });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [connection.id],
    });

    const first = await runtime.listModels();
    expect(first).toEqual({
      models: [
        {
          baseModel: 'deepseek-v4.1-flash',
          model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
          variants: [
            'chatroom-local-ai-gateway/deepseek-v4.1-flash',
            'chatroom-local-ai-gateway/deepseek-v4.1-flash[variant=max]',
            'chatroom-local-ai-gateway/deepseek-v4.1-flash[variant=high]',
          ],
          connectionIds: [connection.id],
        },
        {
          baseModel: 'gpt-5.6-luna',
          model: 'chatroom-local-ai-gateway/gpt-5.6-luna',
          variants: ['chatroom-local-ai-gateway/gpt-5.6-luna'],
          connectionIds: [],
        },
      ],
    });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [],
    });
    const second = await runtime.listModels();
    expect(second.models[0]?.connectionIds).toEqual([]);
    const prefixed = await runtime.setPrecedence({
      model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash[variant=max]',
      connectionIds: [connection.id],
    });
    expect(prefixed).toEqual({ model: 'deepseek-v4.1-flash', connectionIds: [connection.id] });
    const third = await runtime.listModels();
    expect(third.models[0]?.connectionIds).toEqual([connection.id]);
    expect(fetchRawModelCatalog).toHaveBeenCalledTimes(1);
  });

  it('returns a warning and caches catalog failure', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const logs: string[] = [];
    const fetchRawModelCatalog = vi.fn(async () => {
      throw new Error('catalog down');
    });
    const runtime = trackRuntime(
      createAIGateway({
        machineId: 'machine-catalog-fail',
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: (line) => logs.push(line),
        fetchRawModelCatalog,
      })
    );
    await runtime.start();
    expect(runtime.getStatus().state).toBe('ready');
    expect(runtime.getOpencodeModels()).toEqual([]);
    const result = await runtime.listModels();
    expect(result.models).toEqual([]);
    expect(result.warning).toEqual(expect.any(String));
    await runtime.listModels();
    expect(fetchRawModelCatalog).toHaveBeenCalledTimes(1);
    expect(logs.join('\n')).toContain('OpenCode model catalog failed');
  });

  it('returns masked snapshots without raw keys and emits config events for mutations', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const runtime = trackRuntime(
      createAIGateway({
        machineId: 'machine-mutations',
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: () => undefined,
        fetchRawModelCatalog: async () => [RAW_DEEPSEEK],
      })
    );
    await runtime.start();
    const events: AIGatewayPushEvent[] = [];
    runtime.subscribe((event) => events.push(event));

    const rawKey = 'sk-live-mutation-secret-9999';
    const created = await runtime.createConnection({ label: '  Primary  ', apiKey: rawKey });
    expect(created.label).toBe('Primary');
    expect(created.maskedKey).toBe('••••9999');
    expect(JSON.stringify(created)).not.toContain(rawKey);
    expect(events.at(-1)).toEqual({ name: 'aiGateway.configChanged', data: {} });

    await expect(
      runtime.createConnection({ label: ' primary ', apiKey: 'another-key-12345678' })
    ).rejects.toMatchObject({
      code: 'validation_error',
      details: { field: 'label', message: 'Label already exists' },
    });
    await expect(runtime.createConnection({ label: '  ', apiKey: 'key' })).rejects.toMatchObject({
      code: 'validation_error',
      details: { field: 'label', message: 'Label is required' },
    });
    await expect(
      runtime.createConnection({ label: 'Second', apiKey: '   ' })
    ).rejects.toMatchObject({
      code: 'validation_error',
      details: { field: 'apiKey', message: 'API key is required' },
    });

    const renamed = await runtime.renameConnection({ id: created.id, label: 'Renamed' });
    expect(renamed.label).toBe('Renamed');
    const replaced = await runtime.replaceConnectionKey({
      id: created.id,
      apiKey: 'sk-live-replacement-8888',
    });
    expect(replaced.maskedKey).toBe('••••8888');
    expect(JSON.stringify(replaced)).not.toContain('sk-live-replacement-8888');

    const second = await runtime.createConnection({
      label: 'Secondary',
      apiKey: 'key-second-2222',
    });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [created.id, second.id],
    });
    await expect(
      runtime.setPrecedence({
        model: 'deepseek-v4.1-flash',
        connectionIds: [created.id, created.id],
      })
    ).rejects.toMatchObject({
      code: 'validation_error',
      details: { field: 'connectionIds', message: 'Connection IDs must be unique' },
    });
    await expect(runtime.renameConnection({ id: 'missing', label: 'Nope' })).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(runtime.deleteConnection({ id: 'missing' })).rejects.toMatchObject({
      code: 'not_found',
    });

    const disabled = await runtime.setConnectionEnabled({ id: second.id, enabled: false });
    expect(disabled.enabled).toBe(false);
    const snapshot = runtime.getSnapshot();
    expect(snapshot.gateway.state).toBe('ready');
    expect(snapshot.enabled).toBe(true);
    expect(snapshot.connections).toHaveLength(2);
    expect(snapshot.statuses).toEqual([
      { connectionId: created.id, health: 'ready' },
      { connectionId: second.id, health: 'ready' },
    ]);
    expect(snapshot.failoverEvents).toEqual([]);
    expect(snapshot.traffic).toEqual({
      summary: { total: 0, firstAttemptSuccess: 0, failoverSuccess: 0, failed: 0 },
      recent: [],
    });
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain(rawKey);
    expect(serialized).not.toContain('sk-live-replacement-8888');
    expect(serialized).not.toContain('key-second-2222');
    const tokenPath = aiGatewayTokenPath('machine-mutations', home);
    const gatewayToken = (await fs.readFile(tokenPath, 'utf8')).trim();
    expect(serialized).not.toContain(gatewayToken);

    await runtime.deleteConnection({ id: created.id });
    const models = await runtime.listModels();
    expect(models.models[0]?.connectionIds).toEqual([second.id]);
    expect(
      events.filter((event) => event.name === 'aiGateway.configChanged').length
    ).toBeGreaterThanOrEqual(6);
  });

  it('persists connections and precedence across runtime instances', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const makeRuntime = () =>
      trackRuntime(
        createAIGateway({
          machineId: 'machine-persist',
          homeDir: home,
          upstreamBaseUrl: fixture.url,
          port: 0,
          log: () => undefined,
          fetchRawModelCatalog: async () => [RAW_DEEPSEEK],
        })
      );

    const first = makeRuntime();
    await first.start();
    const a = await first.createConnection({ label: 'A', apiKey: 'key-A-persist-1111' });
    const b = await first.createConnection({ label: 'B', apiKey: 'key-B-persist-2222' });
    await first.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [b.id, a.id],
    });
    await first.stop();

    const second = makeRuntime();
    await second.start();
    const snapshot = second.getSnapshot();
    expect(snapshot.enabled).toBe(true);
    expect(snapshot.connections.map((entry) => entry.label)).toEqual(['A', 'B']);
    expect(snapshot.connections[0]?.maskedKey).toBe('••••1111');
    expect(second.getRouting()).toEqual({ baseUrl: expect.any(String), token: expect.any(String) });
    expect(getActiveAIGatewayAvailability()).toEqual({ ready: true, enabled: true });
    const models = await second.listModels();
    expect(models.models[0]?.connectionIds).toEqual([b.id, a.id]);
  });

  it('clears failure state on key replacement and emits a connection status change', async () => {
    const home = await tempHome();
    const server = createServer((req, res) => {
      if (req.headers.authorization === 'Bearer key-bad-auth-1111') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end('{"error":"invalid key"}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('fixture port failed');
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections?.();
        })
    );

    const runtime = trackRuntime(
      createAIGateway({
        machineId: 'machine-replace',
        homeDir: home,
        upstreamBaseUrl: `http://127.0.0.1:${address.port}`,
        port: 0,
        log: () => undefined,
        fetchRawModelCatalog: async () => [RAW_DEEPSEEK],
      })
    );
    await runtime.start();
    const connection = await runtime.createConnection({
      label: 'Primary',
      apiKey: 'key-bad-auth-1111',
    });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [connection.id],
    });
    const status = runtime.getStatus();
    if (status.state !== 'ready') throw new Error('not ready');
    const { request } = await import('node:http');
    await new Promise<void>((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port: status.port,
          path: '/v1/chat/completions',
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-chatroom-gateway-token': runtime.getRouting()?.token ?? '',
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve());
        }
      );
      req.on('error', reject);
      req.end(JSON.stringify({ model: 'deepseek-v4.1-flash' }));
    });
    expect(runtime.getSnapshot().statuses[0]).toMatchObject({
      connectionId: connection.id,
      health: 'error',
      lastFailureKind: 'auth',
    });

    const events: AIGatewayPushEvent[] = [];
    runtime.subscribe((event) => events.push(event));
    await runtime.replaceConnectionKey({
      id: connection.id,
      apiKey: 'key-good-auth-2222',
    });
    expect(runtime.getSnapshot().statuses[0]).toEqual({
      connectionId: connection.id,
      health: 'ready',
    });
    expect(
      events.some(
        (event) => event.name === 'aiGateway.connectionStatus' && event.data.health === 'ready'
      )
    ).toBe(true);
  });
});

describe('createAIGateway rotation persistence and key checks', () => {
  function runtimeFor(
    home: string,
    fixture: { url: string },
    options: { keyCheckTimeoutMs?: number; machineId?: string; log?: (line: string) => void } = {}
  ): AIGatewayRuntime {
    return trackRuntime(
      createAIGateway({
        machineId: options.machineId ?? 'machine-key-check',
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: options.log ?? (() => undefined),
        ...(options.keyCheckTimeoutMs !== undefined
          ? { keyCheckTimeoutMs: options.keyCheckTimeoutMs }
          : {}),
        fetchRawModelCatalog: async () => [RAW_DEEPSEEK, RAW_GPT],
      })
    );
  }

  it('persists an automatic bump across restart and resets key rotations on restart', async () => {
    const home = await tempHome();
    const fixture = await startFixture((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/usage') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"usage":{"rolling":{"status":"ok"}}}');
        return;
      }
      if (req.headers.authorization === 'Bearer key-A-restart') {
        res.writeHead(429, { 'content-type': 'application/json' });
        res.end('{"error":{"type":"rate_limit_error"}}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    const first = runtimeFor(home, fixture, {
      machineId: 'machine-rotate-restart',
    });
    const events: AIGatewayPushEvent[] = [];
    first.subscribe((event) => events.push(event));
    await first.start();
    const status = first.getStatus();
    if (status.state !== 'ready') throw new Error('expected ready gateway');
    const a = await first.createConnection({ label: 'A', apiKey: 'key-A-restart' });
    const b = await first.createConnection({ label: 'B', apiKey: 'key-B-restart' });
    await first.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });

    const firstRouting = first.getRouting();
    if (!firstRouting) throw new Error('expected first routing');
    const response = await postRuntimeProxy(
      status.port,
      { model: 'deepseek-v4.1-flash' },
      firstRouting.token,
      { 'x-opencode-session': 'rotate-restart' }
    );
    expect(response.status).toBe(200);
    expect(first.getSnapshot().keyRotations.total).toBe(1);
    expect(events.some((event) => event.name === 'aiGateway.keyRotation')).toBe(true);

    const configPath = aiGatewayConfigPath('machine-rotate-restart', home);
    const stored = JSON.parse(await fs.readFile(configPath, 'utf8')) as {
      version: number;
      precedence: Record<string, string[]>;
    };
    expect(stored.version).toBe(1);
    expect(stored.precedence['deepseek-v4.1-flash']).toEqual([b.id, a.id]);

    await first.replaceConnectionKey({ id: a.id, apiKey: 'key-A-restart-new' });
    const modelsAfterReplace = await first.listModels();
    expect(
      modelsAfterReplace.models.find((entry) => entry.baseModel === 'deepseek-v4.1-flash')
        ?.connectionIds
    ).toEqual([b.id, a.id]);

    await first.stop();
    const second = runtimeFor(home, fixture, { machineId: 'machine-rotate-restart' });
    await second.start();
    expect(second.getSnapshot().keyRotations).toEqual({ total: 0, recent: [] });
    expect(second.getSnapshot().keyChecks).toEqual([]);
    const models = await second.listModels();
    expect(
      models.models.find((entry) => entry.baseModel === 'deepseek-v4.1-flash')?.connectionIds
    ).toEqual([b.id, a.id]);

    const secondStatus = second.getStatus();
    if (secondStatus.state !== 'ready') throw new Error('expected ready gateway');
    const postsBefore = fixture.requests.filter((entry) => entry.method === 'POST').length;
    const secondRouting = second.getRouting();
    if (!secondRouting) throw new Error('expected second routing');
    expect(secondRouting.token).not.toBe(firstRouting.token);
    const afterRestart = await postRuntimeProxy(
      secondStatus.port,
      { model: 'deepseek-v4.1-flash' },
      secondRouting.token
    );
    expect(afterRestart.status).toBe(200);
    const postsAfter = fixture.requests.filter((entry) => entry.method === 'POST');
    expect(postsAfter).toHaveLength(postsBefore + 1);
    expect(postsAfter.at(-1)?.headers.authorization).toBe('Bearer key-B-restart');
  });

  it('emits checking then a valid result, keeps one in-flight promise per connection, and redacts keys', async () => {
    const home = await tempHome();
    let heldResponse: ServerResponse | undefined;
    const fixture = await startFixture((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/usage') {
        heldResponse = res;
        return;
      }
      res.writeHead(200);
      res.end('ok');
    });
    const runtime = runtimeFor(home, fixture);
    await runtime.start();
    const events: AIGatewayPushEvent[] = [];
    runtime.subscribe((event) => events.push(event));
    const connection = await runtime.createConnection({
      label: 'Primary',
      apiKey: 'key-valid-hold-1234',
    });

    const first = runtime.checkConnectionKey({ id: connection.id });
    const second = runtime.checkConnectionKey({ id: connection.id });
    expect(second).toBe(first);
    await waitForCondition(() => heldResponse !== undefined);
    expect(fixture.requests.filter((entry) => entry.url === '/v1/usage')).toHaveLength(1);

    const checking = runtime.getSnapshot().keyChecks;
    expect(checking).toHaveLength(1);
    expect(checking[0]).toMatchObject({ connectionId: connection.id, status: 'checking' });
    expect(checking[0]).not.toHaveProperty('checkedAt');
    const checkPushes = () =>
      events.filter(
        (event): event is Extract<AIGatewayPushEvent, { name: 'aiGateway.keyCheck' }> =>
          event.name === 'aiGateway.keyCheck'
      );
    expect(checkPushes()).toMatchObject([
      {
        name: 'aiGateway.keyCheck',
        data: {
          connectionId: connection.id,
          check: { connectionId: connection.id, status: 'checking' },
        },
      },
    ]);

    const held = heldResponse;
    if (!held) throw new Error('expected held usage response');
    held.writeHead(200, { 'content-type': 'application/json' });
    held.end('{"usage":{"rolling":{"status":"ok"}}}');
    const result = await first;
    expect(await second).toBe(result);
    expect(result).toMatchObject({
      connectionId: connection.id,
      status: 'valid',
      httpStatus: 200,
      reason: 'Key accepted',
    });
    expect(result?.startedAt).toEqual(expect.any(String));
    expect(result?.checkedAt).toEqual(expect.any(String));
    expect(runtime.getSnapshot().keyChecks).toEqual([result]);
    expect(checkPushes()).toHaveLength(2);
    expect(checkPushes()[1]?.data).toEqual({ connectionId: connection.id, check: result });
    expect(fixture.requests.filter((entry) => entry.url === '/v1/usage')).toHaveLength(1);
    const serialized = JSON.stringify({
      snapshot: runtime.getSnapshot(),
      pushes: checkPushes(),
    });
    expect(serialized).not.toContain('key-valid-hold-1234');
  });

  it('runs checks on different connections independently', async () => {
    const home = await tempHome();
    const held = new Map<string, ServerResponse>();
    const fixture = await startFixture((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/usage') {
        held.set(req.headers.authorization ?? '', res);
        return;
      }
      res.writeHead(200);
      res.end('ok');
    });
    const runtime = runtimeFor(home, fixture);
    await runtime.start();
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-hold-a-1111' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-hold-b-2222' });

    const first = runtime.checkConnectionKey({ id: a.id });
    const second = runtime.checkConnectionKey({ id: b.id });
    await waitForCondition(() => held.size === 2);
    expect(runtime.getSnapshot().keyChecks).toMatchObject([
      { connectionId: a.id, status: 'checking' },
      { connectionId: b.id, status: 'checking' },
    ]);

    const responseA = held.get('Bearer key-hold-a-1111');
    if (!responseA) throw new Error('expected held response for A');
    responseA.writeHead(401, { 'content-type': 'application/json' });
    responseA.end('{"error":"invalid api key"}');
    expect(await first).toMatchObject({
      connectionId: a.id,
      status: 'invalid',
      httpStatus: 401,
      reason: 'Invalid API key (HTTP 401)',
    });
    expect(
      runtime.getSnapshot().keyChecks.find((entry) => entry.connectionId === b.id)?.status
    ).toBe('checking');

    const responseB = held.get('Bearer key-hold-b-2222');
    if (!responseB) throw new Error('expected held response for B');
    responseB.writeHead(200, { 'content-type': 'application/json' });
    responseB.end('{"usage":{"weekly":{"status":"ok"}}}');
    expect(await second).toMatchObject({
      connectionId: b.id,
      status: 'valid',
      httpStatus: 200,
      reason: 'Key accepted',
    });
    expect(fixture.requests.filter((entry) => entry.url === '/v1/usage')).toHaveLength(2);
  });

  it('classifies key check states and leaves routing, cooldown, traffic, and rotations unchanged', async () => {
    const home = await tempHome();
    const fixture = await startFixture((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/usage') {
        const auth = req.headers.authorization;
        if (auth === 'Bearer key-check-rate') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              usage: {
                rolling: { status: 'rate-limited', resetsAt: '2026-01-01T00:05:00.000Z' },
                weekly: { status: 'ok' },
              },
            })
          );
          return;
        }
        if (auth === 'Bearer key-check-invalid') {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end('{"error":"invalid key secret-401-body"}');
          return;
        }
        if (auth === 'Bearer key-check-500') {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end('{"error":"upstream failed secret-500-body"}');
          return;
        }
        if (auth === 'Bearer key-check-network') {
          res.destroy();
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"usage":{"rolling":{"status":"ok"},"weekly":{"status":"ok"}}}');
        return;
      }
      if (req.headers.authorization === 'Bearer key-check-valid') {
        res.writeHead(429, {
          'content-type': 'application/json',
          'retry-after-ms': '60000',
        });
        res.end('{"error":{"type":"rate_limit_error"}}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    const runtime = runtimeFor(home, fixture);
    await runtime.start();
    const status = runtime.getStatus();
    if (status.state !== 'ready') throw new Error('expected ready gateway');
    const valid = await runtime.createConnection({
      label: 'Valid',
      apiKey: 'key-check-valid',
    });
    const fallback = await runtime.createConnection({
      label: 'Fallback',
      apiKey: 'key-check-fallback',
    });
    const rate = await runtime.createConnection({ label: 'Rate', apiKey: 'key-check-rate' });
    const invalid = await runtime.createConnection({
      label: 'Invalid',
      apiKey: 'key-check-invalid',
    });
    const upstreamError = await runtime.createConnection({
      label: 'Error',
      apiKey: 'key-check-500',
    });
    const network = await runtime.createConnection({
      label: 'Network',
      apiKey: 'key-check-network',
    });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [valid.id, fallback.id],
    });
    await runtime.setConnectionEnabled({ id: rate.id, enabled: false });

    const routing = runtime.getRouting();
    if (!routing) throw new Error('expected active routing');
    const proxyResponse = await postRuntimeProxy(
      status.port,
      { model: 'deepseek-v4.1-flash' },
      routing.token,
      { 'x-opencode-session': 'check-side-effects' }
    );
    expect(proxyResponse.status).toBe(200);
    const before = runtime.getSnapshot();
    const modelsBefore = await runtime.listModels();
    expect(before.keyRotations.total).toBe(1);

    const results = [
      await runtime.checkConnectionKey({ id: valid.id }),
      await runtime.checkConnectionKey({ id: rate.id }),
      await runtime.checkConnectionKey({ id: invalid.id }),
      await runtime.checkConnectionKey({ id: upstreamError.id }),
      await runtime.checkConnectionKey({ id: network.id }),
    ];
    expect(results[0]).toMatchObject({
      connectionId: valid.id,
      status: 'valid',
      httpStatus: 200,
      reason: 'Key accepted',
    });
    expect(results[1]).toMatchObject({
      connectionId: rate.id,
      status: 'rate_limited',
      httpStatus: 200,
      reason: 'Usage limit reached on rolling (resets at 2026-01-01T00:05:00.000Z)',
    });
    expect(results[2]).toMatchObject({
      connectionId: invalid.id,
      status: 'invalid',
      httpStatus: 401,
      reason: 'Invalid API key (HTTP 401)',
    });
    expect(results[3]).toMatchObject({
      connectionId: upstreamError.id,
      status: 'could_not_verify',
      httpStatus: 500,
      reason: 'Upstream error (HTTP 500)',
    });
    expect(results[4]).toMatchObject({
      connectionId: network.id,
      status: 'could_not_verify',
      reason: expect.stringMatching(/^Network error/),
    });
    for (const result of results) {
      expect(result?.startedAt).toEqual(expect.any(String));
      expect(result?.checkedAt).toEqual(expect.any(String));
    }

    const after = runtime.getSnapshot();
    expect(after.connections).toEqual(before.connections);
    expect(after.statuses).toEqual(before.statuses);
    expect(after.failoverEvents).toEqual(before.failoverEvents);
    expect(after.traffic).toEqual(before.traffic);
    expect(after.keyRotations).toEqual(before.keyRotations);
    expect(after.keyChecks).toHaveLength(5);
    expect(after.connections.find((entry) => entry.id === rate.id)?.enabled).toBe(false);
    expect(await runtime.listModels()).toEqual(modelsBefore);
    expect(fixture.requests.filter((entry) => entry.method === 'POST')).toHaveLength(2);

    const serialized = JSON.stringify({ checks: after.keyChecks });
    for (const secret of [
      'key-check-valid',
      'key-check-fallback',
      'key-check-rate',
      'key-check-invalid',
      'key-check-500',
      'key-check-network',
      'secret-401-body',
      'secret-500-body',
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('reports timeout as could_not_verify without side effects', async () => {
    const home = await tempHome();
    const fixture = await startFixture((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.on('close', () => undefined);
      if (req.method !== 'GET') res.end('ok');
    });
    const runtime = runtimeFor(home, fixture, { keyCheckTimeoutMs: 25 });
    await runtime.start();
    const connection = await runtime.createConnection({
      label: 'Slow',
      apiKey: 'key-check-timeout-1234',
    });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [connection.id],
    });
    const before = runtime.getSnapshot();
    const result = await runtime.checkConnectionKey({ id: connection.id });
    expect(result).toMatchObject({
      connectionId: connection.id,
      status: 'could_not_verify',
      reason: 'Timed out after 25 ms',
    });
    expect(result).not.toHaveProperty('httpStatus');
    expect(result?.checkedAt).toEqual(expect.any(String));
    const after = runtime.getSnapshot();
    expect(after.connections).toEqual(before.connections);
    expect(after.statuses).toEqual(before.statuses);
    expect(after.traffic).toEqual(before.traffic);
    expect(after.keyRotations).toEqual(before.keyRotations);
    expect(after.keyChecks).toEqual([result]);
    expect(fixture.requests).toHaveLength(1);
  });

  it('discards stale results on key replacement and deletion', async () => {
    const home = await tempHome();
    const held = new Map<string, ServerResponse>();
    const fixture = await startFixture((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/usage') {
        held.set(req.headers.authorization ?? '', res);
        return;
      }
      res.writeHead(200);
      res.end('ok');
    });
    const runtime = runtimeFor(home, fixture);
    await runtime.start();
    const events: AIGatewayPushEvent[] = [];
    runtime.subscribe((event) => events.push(event));
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-old-discard' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-b-discard' });

    const oldPromise = runtime.checkConnectionKey({ id: a.id });
    await waitForCondition(() => held.has('Bearer key-old-discard'));
    await runtime.replaceConnectionKey({ id: a.id, apiKey: 'key-new-discard' });
    expect(await oldPromise).toBeNull();
    expect(runtime.getSnapshot().keyChecks).toEqual([]);
    const checkPushes = () =>
      events.filter(
        (event): event is Extract<AIGatewayPushEvent, { name: 'aiGateway.keyCheck' }> =>
          event.name === 'aiGateway.keyCheck'
      );
    expect(
      checkPushes().filter((event) => event.data.connectionId === a.id && event.data.check === null)
    ).toHaveLength(1);

    const newPromise = runtime.checkConnectionKey({ id: a.id });
    await waitForCondition(() => held.has('Bearer key-new-discard'));
    const newResponse = held.get('Bearer key-new-discard');
    if (!newResponse) throw new Error('expected held response for new key');
    newResponse.writeHead(200, { 'content-type': 'application/json' });
    newResponse.end('{"usage":{"rolling":{"status":"ok"}}}');
    expect(await newPromise).toMatchObject({
      connectionId: a.id,
      status: 'valid',
      reason: 'Key accepted',
    });
    expect(runtime.getSnapshot().keyChecks).toEqual([
      expect.objectContaining({ connectionId: a.id, status: 'valid' }),
    ]);

    const pendingDelete = runtime.checkConnectionKey({ id: b.id });
    await waitForCondition(() => held.has('Bearer key-b-discard'));
    await runtime.deleteConnection({ id: b.id });
    expect(await pendingDelete).toBeNull();
    const snapshot = runtime.getSnapshot();
    expect(snapshot.keyChecks.some((entry) => entry.connectionId === b.id)).toBe(false);
    expect(snapshot.connections.some((entry) => entry.id === b.id)).toBe(false);
    expect(
      checkPushes().filter((event) => event.data.connectionId === b.id && event.data.check === null)
    ).toHaveLength(1);
  });

  it('clears key checks started while a replace-key or delete write is in flight', async () => {
    const home = await tempHome();
    const held = new Map<string, ServerResponse>();
    const fixture = await startFixture((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/usage') {
        held.set(req.headers.authorization ?? '', res);
        return;
      }
      res.writeHead(200);
      res.end('ok');
    });
    const runtime = runtimeFor(home, fixture);
    await runtime.start();
    const events: AIGatewayPushEvent[] = [];
    runtime.subscribe((event) => events.push(event));
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-race-old-1111' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-race-b-2222' });
    const checkPushes = (connectionId: string) =>
      events.filter(
        (event): event is Extract<AIGatewayPushEvent, { name: 'aiGateway.keyCheck' }> =>
          event.name === 'aiGateway.keyCheck' && event.data.connectionId === connectionId
      );

    const replacePromise = runtime.replaceConnectionKey({
      id: a.id,
      apiKey: 'key-race-new-3333',
    });
    const checkDuringReplace = runtime.checkConnectionKey({ id: a.id });
    expect(runtime.getSnapshot().keyChecks).toMatchObject([
      { connectionId: a.id, status: 'checking' },
    ]);
    await replacePromise;
    expect(runtime.getSnapshot().keyChecks).toEqual([]);
    expect(await checkDuringReplace).toBeNull();
    expect(checkPushes(a.id).at(-1)?.data).toEqual({ connectionId: a.id, check: null });

    const deletePromise = runtime.deleteConnection({ id: b.id });
    const checkDuringDelete = runtime.checkConnectionKey({ id: b.id });
    expect(runtime.getSnapshot().keyChecks).toMatchObject([
      { connectionId: b.id, status: 'checking' },
    ]);
    await deletePromise;
    expect(runtime.getSnapshot().keyChecks.some((entry) => entry.connectionId === b.id)).toBe(
      false
    );
    expect(await checkDuringDelete).toBeNull();
    expect(checkPushes(b.id).at(-1)?.data).toEqual({ connectionId: b.id, check: null });
  });

  it('clears key checks on restart and aborts pending checks on stop', async () => {
    const home = await tempHome();
    let hold = false;
    let heldResponse: ServerResponse | undefined;
    const fixture = await startFixture((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/usage' && hold) {
        heldResponse = res;
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"usage":{"rolling":{"status":"ok"}}}');
    });
    const runtime = runtimeFor(home, fixture);
    await runtime.start();
    const connection = await runtime.createConnection({
      label: 'Primary',
      apiKey: 'key-check-restart',
    });
    expect(await runtime.checkConnectionKey({ id: connection.id })).toMatchObject({
      status: 'valid',
    });
    expect(runtime.getSnapshot().keyChecks).toHaveLength(1);
    await runtime.stop();
    await runtime.start();
    expect(runtime.getSnapshot().keyChecks).toEqual([]);

    hold = true;
    const pending = runtime.checkConnectionKey({ id: connection.id });
    await waitForCondition(() => heldResponse !== undefined);
    expect(runtime.getSnapshot().keyChecks).toMatchObject([{ status: 'checking' }]);
    await runtime.stop();
    expect(await pending).toBeNull();
    expect(runtime.getSnapshot().keyChecks).toEqual([]);
    expect(runtime.getSnapshot().keyRotations).toEqual({ total: 0, recent: [] });
  });

  it('rejects a key check for an unknown connection with not_found and no upstream request', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const runtime = runtimeFor(home, fixture);
    await runtime.start();
    const events: AIGatewayPushEvent[] = [];
    runtime.subscribe((event) => events.push(event));
    await expect(runtime.checkConnectionKey({ id: 'missing' })).rejects.toMatchObject({
      code: 'not_found',
      message: 'Connection not found',
    });
    expect(runtime.getSnapshot().keyChecks).toEqual([]);
    expect(events).toEqual([]);
    expect(fixture.requests).toHaveLength(0);
  });

  it('aborts pending checks and clears state on start while recovering from a stopped runtime', async () => {
    const home = await tempHome();
    const fixture = await startFixture((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/usage') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"usage":{"rolling":{"status":"ok"}}}');
        return;
      }
      res.writeHead(200);
      res.end('ok');
    });
    const runtime = runtimeFor(home, fixture);
    await runtime.start();
    const connection = await runtime.createConnection({
      label: 'Primary',
      apiKey: 'key-check-before-stop',
    });
    await runtime.stop();
    expect(await runtime.checkConnectionKey({ id: connection.id })).toMatchObject({
      status: 'valid',
    });
    expect(runtime.getSnapshot().keyChecks).toHaveLength(1);
    await runtime.start();
    expect(runtime.getSnapshot().keyChecks).toEqual([]);
  });
});

describe('createAIGateway precedence apply', () => {
  const RAW_QWEN: OpencodeProviderModel = {
    id: 'qwen-3',
    modelID: 'qwen-3',
    providerID: 'opencode-go',
    name: 'Qwen 3',
    variants: [],
  };

  const RAW_MISTRAL: OpencodeProviderModel = {
    id: 'mistral-small',
    modelID: 'mistral-small',
    providerID: 'opencode-go',
    name: 'Mistral Small',
    variants: [],
  };

  const RAW_OTHER: OpencodeProviderModel = {
    id: 'other-model',
    modelID: 'other-model',
    providerID: 'opencode-go',
    name: 'Other Model',
    variants: [],
  };

  const applyCatalog = [RAW_DEEPSEEK, RAW_GPT, RAW_QWEN, RAW_MISTRAL, RAW_OTHER];

  function applyRuntime(
    home: string,
    fixture: { url: string },
    options: { machineId: string; catalog?: OpencodeProviderModel[] }
  ): AIGatewayRuntime {
    return trackRuntime(
      createAIGateway({
        machineId: options.machineId,
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: () => undefined,
        fetchRawModelCatalog: async () => options.catalog ?? applyCatalog,
      })
    );
  }

  it('copies the exact saved source order to changed targets, skips identical ones, persists, and has no side effects', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const machineId = 'machine-apply-success';
    const runtime = applyRuntime(home, fixture, { machineId });
    const events: AIGatewayPushEvent[] = [];
    runtime.subscribe((event) => events.push(event));
    await runtime.start();
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-apply-1111' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-apply-2222' });
    const c = await runtime.createConnection({ label: 'C', apiKey: 'key-C-apply-3333' });
    await runtime.setConnectionEnabled({ id: b.id, enabled: false });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });
    await runtime.setPrecedence({ model: 'gpt-5.6-luna', connectionIds: [c.id] });
    await runtime.setPrecedence({
      model: 'mistral-small',
      connectionIds: [a.id, b.id],
    });
    await runtime.setPrecedence({ model: 'other-model', connectionIds: [c.id] });

    const beforeSnapshot = runtime.getSnapshot();
    const eventCountBefore = events.length;
    const result = await runtime.applyPrecedence({
      sourceBaseModel: 'chatroom-local-ai-gateway/deepseek-v4.1-flash[variant=max]',
      sourceConnectionIds: [a.id, b.id],
      targetBaseModels: ['chatroom-local-ai-gateway/gpt-5.6-luna', 'qwen-3', 'mistral-small'],
    });

    expect(result).toEqual({
      sourceBaseModel: 'deepseek-v4.1-flash',
      updatedBaseModels: ['gpt-5.6-luna', 'qwen-3'],
    });
    const models = (await runtime.listModels()).models;
    const orderByModel = Object.fromEntries(
      models.map((model) => [model.baseModel, model.connectionIds])
    );
    expect(orderByModel).toEqual({
      'deepseek-v4.1-flash': [a.id, b.id],
      'gpt-5.6-luna': [a.id, b.id],
      'qwen-3': [a.id, b.id],
      'mistral-small': [a.id, b.id],
      'other-model': [c.id],
    });

    const applyEvents = events.slice(eventCountBefore);
    expect(applyEvents).toEqual([{ name: 'aiGateway.configChanged', data: {} }]);
    expect(runtime.getSnapshot()).toEqual(beforeSnapshot);

    const configPath = aiGatewayConfigPath(machineId, home);
    const stored = JSON.parse(await fs.readFile(configPath, 'utf8')) as {
      version: number;
      precedence: Record<string, string[]>;
      [key: string]: unknown;
    };
    expect(stored.version).toBe(1);
    expect(Object.keys(stored).sort()).toEqual(['connections', 'precedence', 'version']);
    expect(stored.precedence).toEqual(orderByModel);

    await runtime.stop();
    const restarted = applyRuntime(home, fixture, { machineId });
    await restarted.start();
    const restartedModels = (await restarted.listModels()).models;
    expect(
      Object.fromEntries(restartedModels.map((model) => [model.baseModel, model.connectionIds]))
    ).toEqual(orderByModel);
  });

  it('returns an empty updated list and leaves config unchanged when all targets match', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const machineId = 'machine-apply-skip';
    const runtime = applyRuntime(home, fixture, { machineId });
    await runtime.start();
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-skip-1111' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-skip-2222' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });
    await runtime.setPrecedence({ model: 'gpt-5.6-luna', connectionIds: [a.id, b.id] });
    const configPath = aiGatewayConfigPath(machineId, home);
    const beforeFile = await fs.readFile(configPath, 'utf8');

    const result = await runtime.applyPrecedence({
      sourceBaseModel: 'deepseek-v4.1-flash',
      sourceConnectionIds: [a.id, b.id],
      targetBaseModels: ['gpt-5.6-luna'],
    });

    expect(result).toEqual({ sourceBaseModel: 'deepseek-v4.1-flash', updatedBaseModels: [] });
    expect(await fs.readFile(configPath, 'utf8')).toBe(beforeFile);
  });

  it('rejects invalid input and stale source orders atomically without changing config or pins', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const machineId = 'machine-apply-invalid';
    const runtime = applyRuntime(home, fixture, {
      machineId,
      catalog: [RAW_DEEPSEEK, RAW_GPT, RAW_QWEN],
    });
    await runtime.start();
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-invalid-1111' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-invalid-2222' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });
    await runtime.setPrecedence({ model: 'gpt-5.6-luna', connectionIds: [b.id] });

    const configPath = aiGatewayConfigPath(machineId, home);
    const beforeFile = await fs.readFile(configPath, 'utf8');
    const events: AIGatewayPushEvent[] = [];
    runtime.subscribe((event) => events.push(event));

    const expectValidation = async (
      input: Parameters<AIGatewayRuntime['applyPrecedence']>[0],
      message: string,
      details?: unknown
    ) => {
      await expect(runtime.applyPrecedence(input)).rejects.toMatchObject({
        code: 'validation_error',
        message,
        ...(details === undefined ? {} : { details }),
      });
    };

    await expectValidation(
      {
        sourceBaseModel: '   ',
        sourceConnectionIds: [a.id, b.id],
        targetBaseModels: ['gpt-5.6-luna'],
      },
      'Source model is required'
    );
    await expectValidation(
      {
        sourceBaseModel: 'deepseek-v4.1-flash',
        sourceConnectionIds: [a.id, b.id],
        targetBaseModels: ['  '],
      },
      'Target model is required'
    );
    await expectValidation(
      {
        sourceBaseModel: 'deepseek-v4.1-flash',
        sourceConnectionIds: [a.id, b.id],
        targetBaseModels: ['gpt-5.6-luna', 'chatroom-local-ai-gateway/gpt-5.6-luna'],
      },
      'Target models must be unique'
    );
    await expectValidation(
      {
        sourceBaseModel: 'deepseek-v4.1-flash',
        sourceConnectionIds: [a.id, b.id],
        targetBaseModels: ['deepseek-v4.1-flash'],
      },
      'Target models must not include the source model'
    );
    await expectValidation(
      {
        sourceBaseModel: 'missing-model',
        sourceConnectionIds: [a.id, b.id],
        targetBaseModels: ['gpt-5.6-luna'],
      },
      'Source model is not in the model catalog'
    );
    await expectValidation(
      {
        sourceBaseModel: 'deepseek-v4.1-flash',
        sourceConnectionIds: [a.id, b.id],
        targetBaseModels: ['missing-target'],
      },
      'Target model missing-target is not in the model catalog'
    );
    await expectValidation(
      {
        sourceBaseModel: 'deepseek-v4.1-flash',
        sourceConnectionIds: [],
        targetBaseModels: ['gpt-5.6-luna'],
      },
      'Source precedence requires at least one connection'
    );
    await expectValidation(
      {
        sourceBaseModel: 'deepseek-v4.1-flash',
        sourceConnectionIds: [a.id, a.id],
        targetBaseModels: ['gpt-5.6-luna'],
      },
      'Connection IDs must be unique',
      { field: 'connectionIds', message: 'Connection IDs must be unique' }
    );
    await expectValidation(
      {
        sourceBaseModel: 'deepseek-v4.1-flash',
        sourceConnectionIds: ['missing'],
        targetBaseModels: ['gpt-5.6-luna'],
      },
      'One or more connections were not found'
    );
    await expectValidation(
      {
        sourceBaseModel: 'deepseek-v4.1-flash',
        sourceConnectionIds: [''],
        targetBaseModels: ['gpt-5.6-luna'],
      },
      'Connection ID is required'
    );
    await expectValidation(
      {
        sourceBaseModel: 'deepseek-v4.1-flash',
        sourceConnectionIds: [b.id, a.id],
        targetBaseModels: ['gpt-5.6-luna'],
      },
      'Source model precedence changed. Review the current order and try again.'
    );
    await expectValidation(
      {
        sourceBaseModel: 'qwen-3',
        sourceConnectionIds: [a.id],
        targetBaseModels: ['gpt-5.6-luna'],
      },
      'Source model precedence changed. Review the current order and try again.'
    );

    expect(events).toEqual([]);
    expect(await fs.readFile(configPath, 'utf8')).toBe(beforeFile);
    const models = (await runtime.listModels()).models;
    expect(
      Object.fromEntries(models.map((model) => [model.baseModel, model.connectionIds]))
    ).toEqual({
      'deepseek-v4.1-flash': [a.id, b.id],
      'gpt-5.6-luna': [b.id],
      'qwen-3': [],
    });
  });

  it('leaves config, models, and event state unchanged when the atomic write fails', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const machineId = 'machine-apply-write-fail';
    const runtime = applyRuntime(home, fixture, {
      machineId,
      catalog: [RAW_DEEPSEEK, RAW_GPT],
    });
    await runtime.start();
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-fail-1111' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-fail-2222' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });
    await runtime.setPrecedence({ model: 'gpt-5.6-luna', connectionIds: [b.id] });
    const configPath = aiGatewayConfigPath(machineId, home);
    const original = await fs.readFile(configPath, 'utf8');
    const events: AIGatewayPushEvent[] = [];
    runtime.subscribe((event) => events.push(event));

    await fs.rm(configPath);
    await fs.mkdir(configPath);
    try {
      await expect(
        runtime.applyPrecedence({
          sourceBaseModel: 'deepseek-v4.1-flash',
          sourceConnectionIds: [a.id, b.id],
          targetBaseModels: ['gpt-5.6-luna'],
        })
      ).rejects.toBeInstanceOf(Error);
      expect(events).toEqual([]);
      const models = (await runtime.listModels()).models;
      expect(
        Object.fromEntries(models.map((model) => [model.baseModel, model.connectionIds]))
      ).toEqual({
        'deepseek-v4.1-flash': [a.id, b.id],
        'gpt-5.6-luna': [b.id],
      });
    } finally {
      await fs.rm(configPath, { recursive: true, force: true });
      await fs.writeFile(configPath, original, { mode: 0o600 });
    }
    expect(await fs.readFile(configPath, 'utf8')).toBe(original);
  });

  it('invalidates pins only for removed connection ids per targeted model', async () => {
    const home = await tempHome();
    const fixture = await startFixture((req, res) => {
      const auth = req.headers.authorization;
      const which =
        auth === 'Bearer key-A-pin-apply' ? 'A' : auth === 'Bearer key-B-pin-apply' ? 'B' : 'C';
      res.writeHead(200, { 'content-type': 'application/json', 'x-fixture-connection': which });
      res.end('{"ok":true}');
    });
    const machineId = 'machine-apply-pins';
    const runtime = applyRuntime(home, fixture, {
      machineId,
      catalog: [RAW_DEEPSEEK, RAW_GPT, RAW_QWEN],
    });
    await runtime.start();
    const status = runtime.getStatus();
    if (status.state !== 'ready') throw new Error('expected ready gateway');
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-pin-apply' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-pin-apply' });
    const c = await runtime.createConnection({ label: 'C', apiKey: 'key-C-pin-apply' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });
    await runtime.setPrecedence({ model: 'gpt-5.6-luna', connectionIds: [c.id] });
    await runtime.setPrecedence({ model: 'qwen-3', connectionIds: [b.id, c.id] });
    const routing = runtime.getRouting();
    if (!routing) throw new Error('expected routing');
    const request = (model: string, session: string) =>
      postRuntimeProxy(status.port, { model }, routing.token, { 'x-opencode-session': session });

    expect((await request('gpt-5.6-luna', 'session-gpt')).headers['x-fixture-connection']).toBe(
      'C'
    );
    expect((await request('qwen-3', 'session-qwen')).headers['x-fixture-connection']).toBe('B');

    const result = await runtime.applyPrecedence({
      sourceBaseModel: 'deepseek-v4.1-flash',
      sourceConnectionIds: [a.id, b.id],
      targetBaseModels: ['gpt-5.6-luna', 'qwen-3'],
    });
    expect(result.updatedBaseModels).toEqual(['gpt-5.6-luna', 'qwen-3']);

    // gpt lost C, so its C pin was invalidated and the session follows the new order to A.
    expect((await request('gpt-5.6-luna', 'session-gpt')).headers['x-fixture-connection']).toBe(
      'A'
    );
    // qwen kept B, so its B pin survives even though A is now first.
    expect((await request('qwen-3', 'session-qwen')).headers['x-fixture-connection']).toBe('B');
  });
});

describe('DeepSeek gateway patch and active routing', () => {
  const DEEPSEEK_DEFINITIONS = [
    {
      id: 'deepseek-v4.1-flash',
      name: 'DeepSeek V4.1 Flash',
      contextWindow: 1048576,
      reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
    },
  ];

  it('writes the patch file at start and publishes DeepSeek models and patch path only while enabled', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const machineId = 'machine-deepseek-routing';
    const runtime = trackRuntime(
      createAIGateway({
        machineId,
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: () => undefined,
        fetchRawModelCatalog: async () => [RAW_DEEPSEEK],
        loadDeepseekGatewayModelDefinitions: async () => DEEPSEEK_DEFINITIONS,
      })
    );

    await runtime.start();
    const status = runtime.getStatus();
    if (status.state !== 'ready') throw new Error('expected ready gateway');

    const patchPath = aiGatewayDeepseekPatchPath(machineId, home);
    expect((await fs.stat(patchPath)).mode & 0o777).toBe(0o600);
    expect((await fs.stat(dirname(patchPath))).mode & 0o777).toBe(0o700);
    const patchText = await fs.readFile(patchPath, 'utf8');
    expect(patchText).toContain('id: llm-pi-ai-chatroom-gateway');
    expect(patchText).toContain("name: '@deepseek-ai/dsh-llm-pi-ai/provider'");
    expect(patchText).toContain(`baseURL: http://127.0.0.1:${status.port}/v1`);
    expect(patchText).toContain(
      'x-chatroom-gateway-token: !!js process.env.CHATROOM_LOCAL_AI_GATEWAY_TOKEN'
    );
    expect(patchText).toContain(
      'x-opencode-session: !!js process.env.CHATROOM_LOCAL_AI_GATEWAY_SESSION_ID'
    );
    expect(patchText).toContain('apiKeyEnv: CHATROOM_LOCAL_AI_GATEWAY_API_KEY');
    expect(patchText).toContain('thinkingFormat: deepseek');
    expect(patchText).toContain('id: deepseek-v4.1-flash');
    expect(patchText).toContain('name: DeepSeek V4.1 Flash');
    expect(patchText).toContain('contextWindow: 1048576');

    const initialToken = (await fs.readFile(aiGatewayTokenPath(machineId, home), 'utf8')).trim();
    expect(patchText).not.toContain(initialToken);
    expect(getActiveAIGatewayRouting()).toBeUndefined();
    expect(getActiveAIGatewayDeepseekModels()).toEqual([]);
    expect(getActiveAIGatewayDeepseekPatchPath()).toBeUndefined();

    // Saving the first connection publishes the DeepSeek state live.
    const connection = await runtime.createConnection({
      label: 'Primary',
      apiKey: 'key-deepseek-1111',
    });
    const routing = runtime.getRouting();
    expect(routing).toEqual({ baseUrl: `http://127.0.0.1:${status.port}`, token: initialToken });
    expect(getActiveAIGatewayDeepseekModels()).toEqual(DEEPSEEK_DEFINITIONS);
    expect(getActiveAIGatewayDeepseekPatchPath()).toBe(patchPath);
    expect(await fs.readFile(patchPath, 'utf8')).not.toContain(initialToken);

    // Deleting the last connection clears routing and DeepSeek state live.
    await runtime.deleteConnection({ id: connection.id });
    expect(getActiveAIGatewayRouting()).toBeUndefined();
    expect(getActiveAIGatewayDeepseekModels()).toEqual([]);
    expect(getActiveAIGatewayDeepseekPatchPath()).toBeUndefined();

    // A re-created connection publishes again; stop clears all state.
    await runtime.createConnection({ label: 'Replacement', apiKey: 'key-deepseek-2222' });
    expect(getActiveAIGatewayDeepseekModels()).toEqual(DEEPSEEK_DEFINITIONS);
    await runtime.stop();
    expect(getActiveAIGatewayDeepseekModels()).toEqual([]);
    expect(getActiveAIGatewayDeepseekPatchPath()).toBeUndefined();
  });

  it('starts without DeepSeek models when the definitions are empty, removes a stale patch file, and selection reports catalog-unavailable', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const machineId = 'machine-deepseek-empty';
    const patchPath = aiGatewayDeepseekPatchPath(machineId, home);
    await fs.mkdir(dirname(patchPath), { recursive: true });
    await fs.writeFile(patchPath, 'stale patch', { mode: 0o600 });
    const runtime = trackRuntime(
      createAIGateway({
        machineId,
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: () => undefined,
        fetchRawModelCatalog: async () => [],
        loadDeepseekGatewayModelDefinitions: async () => [],
      })
    );

    await runtime.start();
    expect(runtime.getStatus().state).toBe('ready');
    await expect(fs.access(patchPath)).rejects.toThrow();

    await runtime.createConnection({ label: 'Primary', apiKey: 'key-deepseek-3333' });
    expect(getActiveAIGatewayDeepseekModels()).toEqual([]);
    expect(getActiveAIGatewayDeepseekPatchPath()).toBeUndefined();
    expect(() =>
      assertGatewayModelSelection('chatroom-local-ai-gateway/deepseek-v4.1-flash', 'deepseek-sdk')
    ).toThrow(
      'AI Gateway model catalog is unavailable, so model chatroom-local-ai-gateway/deepseek-v4.1-flash cannot run. Retry when the DeepSeek gateway model definitions are available.'
    );
    await runtime.stop();
  });

  it('starts without DeepSeek models when the definitions loader fails', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const machineId = 'machine-deepseek-throws';
    const logs: string[] = [];
    const runtime = trackRuntime(
      createAIGateway({
        machineId,
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: (line) => logs.push(line),
        fetchRawModelCatalog: async () => [],
        loadDeepseekGatewayModelDefinitions: async () => {
          throw new Error('definitions unavailable');
        },
      })
    );

    await runtime.start();
    expect(runtime.getStatus().state).toBe('ready');
    const patchPath = aiGatewayDeepseekPatchPath(machineId, home);
    await expect(fs.access(patchPath)).rejects.toThrow();
    expect(logs.join('\n')).toContain('DeepSeek gateway model definitions failed');
    await runtime.createConnection({ label: 'Primary', apiKey: 'key-deepseek-4444' });
    expect(getActiveAIGatewayDeepseekModels()).toEqual([]);
    expect(getActiveAIGatewayDeepseekPatchPath()).toBeUndefined();
    await runtime.stop();
  });

  it('builds DeepSeek definitions from the live catalog at start and writes per-model openai compat', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const machineId = 'machine-deepseek-live-start';
    const runtime = trackRuntime(
      createAIGateway({
        machineId,
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: () => undefined,
        fetchRawModelCatalog: async () => [RAW_DEEPSEEK, RAW_MUSE],
        loadDeepseekGatewayModelDefinitions: async () => DEEPSEEK_DEFINITIONS,
      })
    );

    await runtime.start();
    await runtime.createConnection({ label: 'Primary', apiKey: 'key-deepseek-live-1111' });

    expect(getActiveAIGatewayDeepseekModels()).toEqual([
      DEEPSEEK_DEFINITIONS[0],
      {
        id: 'muse-ember-1.1',
        name: 'Muse Ember 1.1',
        contextWindow: 1048576,
        maxTokens: 270000,
        reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
        thinkingFormat: 'openai',
      },
    ]);

    const patchPath = aiGatewayDeepseekPatchPath(machineId, home);
    const parsed = parse(await fs.readFile(patchPath, 'utf8'), { logLevel: 'silent' }) as {
      insert: { config: { models: Record<string, unknown>[] } }[];
    }[];
    expect(parsed[0]?.insert[0]?.config.models).toEqual([
      {
        id: 'deepseek-v4.1-flash',
        name: 'DeepSeek V4.1 Flash',
        contextWindow: 1048576,
        reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
      },
      {
        id: 'muse-ember-1.1',
        name: 'Muse Ember 1.1',
        contextWindow: 1048576,
        maxTokens: 270000,
        reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
        compat: { thinkingFormat: 'openai' },
      },
    ]);
    await runtime.stop();
  });

  it('reloads DeepSeek definitions from the live catalog on refresh and rewrites the patch', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const machineId = 'machine-deepseek-refresh';
    const patchPath = aiGatewayDeepseekPatchPath(machineId, home);
    let rawCatalog: OpencodeProviderModel[] = [RAW_DEEPSEEK];
    const runtime = trackRuntime(
      createAIGateway({
        machineId,
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: () => undefined,
        fetchRawModelCatalog: async () => rawCatalog,
        loadDeepseekGatewayModelDefinitions: async () => DEEPSEEK_DEFINITIONS,
      })
    );

    await runtime.start();
    await runtime.createConnection({ label: 'Primary', apiKey: 'key-deepseek-refresh-1111' });
    expect(getActiveAIGatewayDeepseekModels()).toEqual(DEEPSEEK_DEFINITIONS);
    expect(getActiveAIGatewayDeepseekPatchPath()).toBe(patchPath);
    expect(await fs.readFile(patchPath, 'utf8')).not.toContain('muse-ember-1.1');

    rawCatalog = [RAW_DEEPSEEK, RAW_MUSE];
    await runtime.refreshModelCatalog();

    const withMuse = getActiveAIGatewayDeepseekModels();
    expect(withMuse.map((model) => model.id)).toEqual(['deepseek-v4.1-flash', 'muse-ember-1.1']);
    expect(withMuse[1]).toEqual({
      id: 'muse-ember-1.1',
      name: 'Muse Ember 1.1',
      contextWindow: 1048576,
      maxTokens: 270000,
      reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
      thinkingFormat: 'openai',
    });
    expect(getActiveAIGatewayDeepseekPatchPath()).toBe(patchPath);
    const patchWithMuse = await fs.readFile(patchPath, 'utf8');
    expect(patchWithMuse).toContain('id: muse-ember-1.1');
    expect(patchWithMuse).toContain('reasoningEfforts:');
    expect(patchWithMuse).toContain('compat:');
    expect(patchWithMuse).toContain('thinkingFormat: openai');

    rawCatalog = [];
    await runtime.refreshModelCatalog();

    expect(getActiveAIGatewayDeepseekModels()).toEqual(DEEPSEEK_DEFINITIONS);
    expect(getActiveAIGatewayDeepseekPatchPath()).toBe(patchPath);
    const patchWithoutMuse = await fs.readFile(patchPath, 'utf8');
    expect(patchWithoutMuse).not.toContain('muse-ember-1.1');
    expect(patchWithoutMuse).toContain('id: deepseek-v4.1-flash');
    await runtime.stop();
  });

  it('keeps the previous DeepSeek state when a refresh patch write fails', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const machineId = 'machine-deepseek-refresh-write-fail';
    const patchPath = aiGatewayDeepseekPatchPath(machineId, home);
    const logs: string[] = [];
    let rawCatalog: OpencodeProviderModel[] = [RAW_DEEPSEEK];
    const runtime = trackRuntime(
      createAIGateway({
        machineId,
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: (line) => logs.push(line),
        fetchRawModelCatalog: async () => rawCatalog,
        loadPiGatewayModelDefinitions: async () => BUNDLED_WITHOUT_MUSE,
        loadDeepseekGatewayModelDefinitions: async () => DEEPSEEK_DEFINITIONS,
      })
    );

    await runtime.start();
    await runtime.createConnection({ label: 'Primary', apiKey: 'key-deepseek-fail-1111' });
    expect(getActiveAIGatewayDeepseekModels()).toEqual(DEEPSEEK_DEFINITIONS);
    expect(getActiveAIGatewayDeepseekPatchPath()).toBe(patchPath);

    // Replace the patch file with a directory so the atomic rename fails.
    await fs.rm(patchPath);
    await fs.mkdir(patchPath);

    rawCatalog = [RAW_DEEPSEEK, RAW_MUSE];
    await expect(runtime.refreshModelCatalog()).resolves.toBeUndefined();

    expect(logs.join('\n')).toContain('[ai-gateway] DeepSeek gateway patch write failed:');
    expect(getActiveAIGatewayDeepseekModels()).toEqual(DEEPSEEK_DEFINITIONS);
    expect(getActiveAIGatewayDeepseekPatchPath()).toBe(patchPath);

    const written = await readPiModels(runtime.getPiModelsPath());
    expect(
      written.providers['chatroom-local-ai-gateway']?.models?.map((model) => model.id)
    ).toEqual(['deepseek-v4.1-flash', 'muse-ember-1.1']);
    await runtime.stop();
  });

  it('does not rewrite the patch when refresh stops during the DeepSeek definitions load', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const machineId = 'machine-deepseek-refresh-stop-race';
    const patchPath = aiGatewayDeepseekPatchPath(machineId, home);
    let releaseDefinitions: ((definitions: DeepseekGatewayModelDefinition[]) => void) | undefined;
    let definitionCalls = 0;
    const runtime = trackRuntime(
      createAIGateway({
        machineId,
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: () => undefined,
        fetchRawModelCatalog: async () => [RAW_DEEPSEEK, RAW_MUSE],
        loadDeepseekGatewayModelDefinitions: () => {
          definitionCalls += 1;
          if (definitionCalls === 1) return Promise.resolve(DEEPSEEK_DEFINITIONS);
          return new Promise<DeepseekGatewayModelDefinition[]>((resolve) => {
            releaseDefinitions = resolve;
          });
        },
      })
    );

    await runtime.start();
    await runtime.createConnection({ label: 'Primary', apiKey: 'key-deepseek-race-1111' });
    const before = await fs.readFile(patchPath, 'utf8');

    const refresh = runtime.refreshModelCatalog();
    await waitForCondition(() => releaseDefinitions !== undefined);
    await runtime.stop();
    releaseDefinitions?.([{ id: 'stale-write', name: 'Stale Write' }]);
    await expect(refresh).resolves.toBeUndefined();

    expect(await fs.readFile(patchPath, 'utf8')).toBe(before);
    expect(getActiveAIGatewayDeepseekModels()).toEqual([]);
  });

  it('logs a DeepSeek loader failure at refresh and still rewrites the patch from the live catalog', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const machineId = 'machine-deepseek-refresh-loader-fail';
    const patchPath = aiGatewayDeepseekPatchPath(machineId, home);
    const logs: string[] = [];
    let loaderFails = false;
    let rawCatalog: OpencodeProviderModel[] = [RAW_DEEPSEEK];
    const runtime = trackRuntime(
      createAIGateway({
        machineId,
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: (line) => logs.push(line),
        fetchRawModelCatalog: async () => rawCatalog,
        loadDeepseekGatewayModelDefinitions: async () => {
          if (loaderFails) throw new Error('definitions down');
          return DEEPSEEK_DEFINITIONS;
        },
      })
    );

    await runtime.start();
    await runtime.createConnection({ label: 'Primary', apiKey: 'key-deepseek-loader-fail-1111' });

    loaderFails = true;
    rawCatalog = [RAW_DEEPSEEK, RAW_MUSE];
    await expect(runtime.refreshModelCatalog()).resolves.toBeUndefined();

    expect(logs.join('\n')).toContain(
      'DeepSeek gateway model definitions failed: definitions down'
    );
    const parsed = parse(await fs.readFile(patchPath, 'utf8'), { logLevel: 'silent' }) as {
      insert: { config: { models: Record<string, unknown>[] } }[];
    }[];
    const models = parsed[0]?.insert[0]?.config.models ?? [];
    expect(models.map((model) => model.id)).toEqual(['deepseek-v4.1-flash', 'muse-ember-1.1']);
    expect(models[1]).toMatchObject({
      reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
      compat: { thinkingFormat: 'openai' },
    });
    expect(getActiveAIGatewayDeepseekModels().map((model) => model.id)).toEqual([
      'deepseek-v4.1-flash',
      'muse-ember-1.1',
    ]);
  });
});

describe('createAIGateway usage report', () => {
  function usageRuntime(
    home: string,
    fixture: { url: string },
    options: { usageTimeoutMs?: number; machineId?: string } = {}
  ): AIGatewayRuntime {
    return trackRuntime(
      createAIGateway({
        machineId: options.machineId ?? 'machine-usage',
        homeDir: home,
        upstreamBaseUrl: fixture.url,
        port: 0,
        log: () => undefined,
        ...(options.usageTimeoutMs !== undefined ? { usageTimeoutMs: options.usageTimeoutMs } : {}),
        fetchRawModelCatalog: async () => [RAW_DEEPSEEK],
      })
    );
  }

  it('probes GET /v1/usage once per saved connection with each key and returns meters', async () => {
    const home = await tempHome();
    const seenAuth: string[] = [];
    const fixture = await startFixture((req, res) => {
      if (req.method !== 'GET' || req.url !== '/v1/usage') {
        res.writeHead(404);
        res.end('unexpected');
        return;
      }
      const auth = req.headers.authorization ?? '';
      seenAuth.push(auth);
      res.writeHead(200, { 'content-type': 'application/json' });
      if (auth === 'Bearer key-usage-a') {
        res.end(
          JSON.stringify({
            usage: {
              rolling: { status: 'ok', percent: 30, resetsAt: '2026-11-21T15:00:00.000Z' },
              weekly: { status: 'rate-limited', percent: 100 },
              monthly: { status: 'ok', percent: 50 },
            },
          })
        );
        return;
      }
      res.end(JSON.stringify({ usage: { rolling: { status: 'ok', percent: 5 } } }));
    });
    const runtime = usageRuntime(home, fixture, { machineId: 'machine-usage-read' });
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-usage-a' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-usage-b' });
    await runtime.setConnectionEnabled({ id: b.id, enabled: false });
    const before = runtime.getSnapshot();
    const events: AIGatewayPushEvent[] = [];
    runtime.subscribe((event) => events.push(event));

    const report = await runtime.getUsage();

    expect(seenAuth.sort()).toEqual(['Bearer key-usage-a', 'Bearer key-usage-b']);
    expect(fixture.requests).toHaveLength(2);
    expect(report.providers).toHaveLength(1);
    expect(report.providers[0]).toMatchObject({ providerId: 'opencode-go', label: 'OpenCode Go' });
    expect(report.providers[0]?.connections).toEqual([
      {
        connectionId: a.id,
        label: 'A',
        enabled: true,
        status: 'ok',
        httpStatus: 200,
        meters: [
          { name: 'rolling', status: 'ok', percent: 30, resetsAt: '2026-11-21T15:00:00.000Z' },
          { name: 'weekly', status: 'rate-limited', percent: 100 },
          { name: 'monthly', status: 'ok', percent: 50 },
        ],
      },
      {
        connectionId: b.id,
        label: 'B',
        enabled: false,
        status: 'ok',
        httpStatus: 200,
        meters: [{ name: 'rolling', status: 'ok', percent: 5 }],
      },
    ]);
    expect(Number.isFinite(Date.parse(report.fetchedAt))).toBe(true);

    const after = runtime.getSnapshot();
    expect(after.traffic).toEqual(before.traffic);
    expect(after.traffic.recent).toEqual([]);
    expect(after.keyChecks).toEqual(before.keyChecks);
    expect(after.keyRotations).toEqual(before.keyRotations);
    expect(after.failoverEvents).toEqual(before.failoverEvents);
    expect(after.statuses).toEqual(before.statuses);
    expect(after.connections).toEqual(before.connections);
    expect(events).toEqual([]);
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain('key-usage-a');
    expect(serialized).not.toContain('key-usage-b');
  });

  it('maps 403 to not_covered and 401 to invalid_key without exposing bodies or keys', async () => {
    const home = await tempHome();
    const fixture = await startFixture((req, res) => {
      if (req.headers.authorization === 'Bearer key-usage-forbidden') {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end('{"error":{"type":"GoUsageLimitError","message":"secret-403-body"}}');
        return;
      }
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end('{"error":"secret-401-body"}');
    });
    const runtime = usageRuntime(home, fixture, { machineId: 'machine-usage-errors' });
    const forbidden = await runtime.createConnection({
      label: 'Forbidden',
      apiKey: 'key-usage-forbidden',
    });
    const unauthorized = await runtime.createConnection({
      label: 'Unauthorized',
      apiKey: 'key-usage-unauthorized',
    });

    const report = await runtime.getUsage();

    expect(report.providers[0]?.connections).toEqual([
      {
        connectionId: forbidden.id,
        label: 'Forbidden',
        enabled: true,
        status: 'not_covered',
        meters: [],
        httpStatus: 403,
        reason: 'Key is not covered by OpenCode Go (HTTP 403)',
      },
      {
        connectionId: unauthorized.id,
        label: 'Unauthorized',
        enabled: true,
        status: 'invalid_key',
        meters: [],
        httpStatus: 401,
        reason: 'Invalid API key (HTTP 401)',
      },
    ]);
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain('secret-403-body');
    expect(serialized).not.toContain('secret-401-body');
    expect(serialized).not.toContain('key-usage-forbidden');
    expect(serialized).not.toContain('key-usage-unauthorized');
  });

  it('returns Timed out after usageTimeoutMs for a hung usage probe', async () => {
    const home = await tempHome();
    const fixture = await startFixture((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.on('close', () => undefined);
    });
    const runtime = usageRuntime(home, fixture, {
      machineId: 'machine-usage-timeout',
      usageTimeoutMs: 30,
    });
    const connection = await runtime.createConnection({
      label: 'Slow',
      apiKey: 'key-usage-slow',
    });

    const report = await runtime.getUsage();

    expect(report.providers[0]?.connections[0]).toEqual({
      connectionId: connection.id,
      label: 'Slow',
      enabled: true,
      status: 'unavailable',
      meters: [],
      reason: 'Timed out after 30 ms',
    });
    expect(report.providers[0]?.connections[0]).not.toHaveProperty('httpStatus');
  });

  it('returns no providers and makes zero upstream requests with no saved connections', async () => {
    const home = await tempHome();
    const fixture = await startFixture();
    const runtime = usageRuntime(home, fixture, { machineId: 'machine-usage-empty' });

    const report = await runtime.getUsage();

    expect(report.providers).toEqual([]);
    expect(Number.isFinite(Date.parse(report.fetchedAt))).toBe(true);
    expect(fixture.requests).toHaveLength(0);
  });
});
