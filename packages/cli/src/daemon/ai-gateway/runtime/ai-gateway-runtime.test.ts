import * as fs from 'node:fs/promises';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  getActiveAIGatewayOpencodeModels,
  getActiveAIGatewayRouting,
  setActiveAIGatewayRouting,
} from './active-routing.js';
import { createAIGateway } from './ai-gateway-runtime.js';
import type { AIGatewayRuntime } from './ai-gateway-runtime.js';
import type { OpencodeProviderModel } from '../../infrastructure/local/harness/services/opencode-sdk/opencode-model-catalog.js';
import { aiGatewayConfigPath, aiGatewayDir, aiGatewayPiModelsPath } from '../config/paths.js';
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

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
});

async function tempHome(): Promise<string> {
  const home = await fs.mkdtemp(join(tmpdir(), 'ai-gateway-runtime-test-'));
  cleanups.push(async () => {
    await fs.rm(home, { recursive: true, force: true });
  });
  return home;
}

async function startFixture(): Promise<{ server: Server; url: string; port: number }> {
  const server = createServer((_req, res) => {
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
  return { server, url: `http://127.0.0.1:${address.port}`, port: address.port };
}

function trackRuntime(runtime: AIGatewayRuntime): AIGatewayRuntime {
  cleanups.push(async () => {
    await runtime.stop();
  });
  return runtime;
}

describe('createAIGateway lifecycle', () => {
  it('starts on loopback, writes the Pi models file with user-only permissions, and stops cleanly', async () => {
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
    const routing = runtime.getRouting();
    expect(routing).toEqual({ baseUrl: `http://127.0.0.1:${status.port}` });
    expect(events.some((event) => event.name === 'aiGateway.gatewayStatus')).toBe(true);

    const tokenPath = join(home, '.chatroom', 'daemon', 'machine-life', 'ai-gateway.token');
    await expect(fs.access(tokenPath)).rejects.toThrow();
    expect((await fs.stat(aiGatewayDir('machine-life', home))).mode & 0o777).toBe(0o700);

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
    expect(gatewayProvider?.baseUrl).toBe(routing?.baseUrl);
    expect(gatewayProvider?.apiKey).toBe('chatroom-local-ai-gateway');
    expect(gatewayProvider).not.toHaveProperty('headers');
    expect(gatewayProvider?.compat).toEqual({
      sendSessionAffinityHeaders: true,
      sessionAffinityFormat: 'openai',
      promptCacheKeyMode: 'enabled',
    });
    expect(gatewayProvider?.models?.length).toBeGreaterThan(0);

    // Repeated start is idempotent while ready.
    await runtime.start();
    expect(runtime.getRouting()).toEqual(routing);

    setActiveAIGatewayRouting(
      runtime.getRouting(),
      runtime.getPiModelsPath(),
      runtime.getOpencodeModels()
    );
    expect(getActiveAIGatewayRouting()).toEqual(routing);
    expect(getActiveAIGatewayOpencodeModels()).toEqual([RAW_DEEPSEEK]);
    await runtime.stop();
    expect(getActiveAIGatewayRouting()).toBeUndefined();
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

    // A restart preserves config, writes no token file, and leaves a stale token file untouched.
    await fs.writeFile(tokenPath, 'stale-token-value', { mode: 0o600 });
    await runtime.start();
    expect(runtime.getRouting()).toEqual({ baseUrl: expect.any(String) });
    expect(await fs.readFile(tokenPath, 'utf8')).toBe('stale-token-value');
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
    const ownRouting = runtime.getRouting();
    if (!ownRouting) throw new Error('expected ready routing');
    setActiveAIGatewayRouting(ownRouting, runtime.getPiModelsPath(), runtime.getOpencodeModels());

    const foreignRouting = { baseUrl: 'http://127.0.0.1:59999' };
    setActiveAIGatewayRouting(foreignRouting);
    await runtime.stop();

    expect(getActiveAIGatewayRouting()).toEqual(foreignRouting);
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
    await expect(runtime.stop()).resolves.toBeUndefined();
    expect(runtime.getStatus()).toEqual({ state: 'stopped' });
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
        fetchRawModelCatalog: async () => [RAW_DEEPSEEK],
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
    await expect(fs.access(runtime.getPiModelsPath())).rejects.toThrow();
    await expect(runtime.stop()).resolves.toBeUndefined();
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
    expect(snapshot.connections).toHaveLength(2);
    expect(snapshot.statuses).toEqual([
      { connectionId: created.id, health: 'ready' },
      { connectionId: second.id, health: 'ready' },
    ]);
    expect(snapshot.failoverEvents).toEqual([]);
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain(rawKey);
    expect(serialized).not.toContain('sk-live-replacement-8888');
    expect(serialized).not.toContain('key-second-2222');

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
    expect(snapshot.connections.map((entry) => entry.label)).toEqual(['A', 'B']);
    expect(snapshot.connections[0]?.maskedKey).toBe('••••1111');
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
