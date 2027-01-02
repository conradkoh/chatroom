import * as fs from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Socket } from 'socket.io';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerAIGatewaySocketHandlers } from './handlers.js';
import type { SocketAck } from '../../domain/entities/socket-ack.js';
import { aiGatewayTokenPath } from '../config/paths.js';
import { createAIGateway } from '../runtime/ai-gateway-runtime.js';
import type { AIGatewayRuntime } from '../runtime/ai-gateway-runtime.js';
import type {
  AIGatewayPushEvent,
  FailoverEventView,
  KeyCheckEntryView,
  KeyRotationEventView,
  TrafficEntryView,
  TrafficSummaryView,
} from '../types.js';

type Handler = (...args: unknown[]) => void;

class FakeSocket {
  readonly handlers = new Map<string, Handler>();
  readonly emitted: { event: string; data: unknown }[] = [];

  on(event: string, handler: Handler): this {
    this.handlers.set(event, handler);
    return this;
  }

  off(event: string, handler: Handler): this {
    if (this.handlers.get(event) === handler) this.handlers.delete(event);
    return this;
  }

  emit(event: string, data: unknown): boolean {
    this.emitted.push({ event, data });
    return true;
  }

  call(event: string, payload?: unknown): Promise<SocketAck<unknown>> {
    const handler = this.handlers.get(event);
    if (!handler) throw new Error(`No handler registered for ${event}`);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`No ack for ${event}`)), 2000);
      const ack = (response: SocketAck<unknown>) => {
        clearTimeout(timer);
        resolve(response);
      };
      if (payload === undefined) handler(ack);
      else handler(payload, ack);
    });
  }
}

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
});

async function createTestRuntime(): Promise<AIGatewayRuntime> {
  const home = await fs.mkdtemp(join(tmpdir(), 'ai-gateway-socket-test-'));
  const runtime = createAIGateway({
    machineId: 'machine-socket',
    homeDir: home,
    port: 0,
    log: () => undefined,
    fetchRawModelCatalog: async () => [
      {
        id: 'deepseek-v4.1-flash',
        modelID: 'deepseek-v4.1-flash',
        providerID: 'opencode-go',
        name: 'DeepSeek V4.1 Flash',
        variants: [],
      },
    ],
  });
  cleanups.push(async () => {
    await runtime.stop();
    await fs.rm(home, { recursive: true, force: true });
  });
  return runtime;
}

function register(runtime: AIGatewayRuntime | undefined): {
  socket: FakeSocket;
  cleanup: () => void;
} {
  const socket = new FakeSocket();
  const cleanup = registerAIGatewaySocketHandlers(socket as unknown as Socket, () => runtime);
  return { socket, cleanup };
}

function expectOk<T>(ack: SocketAck<unknown>): T {
  if (!ack.ok) throw new Error(`Expected ok ack, got ${JSON.stringify(ack.error)}`);
  return ack.data as T;
}

describe('registerAIGatewaySocketHandlers', () => {
  it('acks success for every client event and never returns raw keys', async () => {
    const runtime = await createTestRuntime();
    const { socket } = register(runtime);

    const snapshot = expectOk<{
      gateway: { state: string };
      enabled: boolean;
      connections: unknown[];
      traffic: { summary: Record<string, number>; recent: unknown[] };
      keyRotations: { total: number; recent: unknown[] };
      keyChecks: unknown[];
    }>(await socket.call('aiGateway.snapshot', {}));
    expect(snapshot.gateway.state).toBe('stopped');
    expect(snapshot.enabled).toBe(false);
    expect(snapshot.connections).toEqual([]);
    expect(snapshot.traffic).toEqual({
      summary: { total: 0, firstAttemptSuccess: 0, failoverSuccess: 0, failed: 0 },
      recent: [],
    });
    expect(snapshot.keyRotations).toEqual({ total: 0, recent: [] });
    expect(snapshot.keyChecks).toEqual([]);

    const models = expectOk<{ models: { baseModel: string; model: string }[] }>(
      await socket.call('aiGateway.models.list', {})
    );
    expect(models.models[0]?.baseModel).toBe('deepseek-v4.1-flash');
    expect(models.models[0]?.model).toBe('chatroom-local-ai-gateway/deepseek-v4.1-flash');

    const rawKey = 'sk-socket-create-secret-1234';
    const created = expectOk<{ id: string; maskedKey: string; label: string }>(
      await socket.call('aiGateway.connection.create', { label: 'Primary', apiKey: rawKey })
    );
    expect(created.label).toBe('Primary');
    expect(created.maskedKey).toBe('••••1234');
    expect(JSON.stringify(created)).not.toContain(rawKey);
    const enabledSnapshot = expectOk<{ enabled: boolean }>(
      await socket.call('aiGateway.snapshot', {})
    );
    expect(enabledSnapshot.enabled).toBe(true);

    const renamed = expectOk<{ label: string }>(
      await socket.call('aiGateway.connection.rename', { id: created.id, label: 'Renamed' })
    );
    expect(renamed.label).toBe('Renamed');

    const newKey = 'sk-socket-replace-secret-5678';
    const replaced = expectOk<{ maskedKey: string }>(
      await socket.call('aiGateway.connection.replaceKey', { id: created.id, apiKey: newKey })
    );
    expect(replaced.maskedKey).toBe('••••5678');
    expect(JSON.stringify(replaced)).not.toContain(newKey);

    const disabled = expectOk<{ enabled: boolean }>(
      await socket.call('aiGateway.connection.setEnabled', { id: created.id, enabled: false })
    );
    expect(disabled.enabled).toBe(false);

    const precedence = expectOk<{ model: string; connectionIds: string[] }>(
      await socket.call('aiGateway.precedence.set', {
        model: 'deepseek-v4.1-flash',
        connectionIds: [created.id],
      })
    );
    expect(precedence).toEqual({ model: 'deepseek-v4.1-flash', connectionIds: [created.id] });

    const deleted = expectOk<{ deleted: boolean }>(
      await socket.call('aiGateway.connection.delete', { id: created.id })
    );
    expect(deleted.deleted).toBe(true);

    const finalSnapshot = expectOk<{
      enabled: boolean;
      connections: unknown[];
      statuses: unknown[];
    }>(await socket.call('aiGateway.snapshot'));
    expect(finalSnapshot.enabled).toBe(false);
    expect(finalSnapshot.connections).toEqual([]);
    expect(finalSnapshot.statuses).toEqual([]);

    const emitted = JSON.stringify(socket.emitted);
    expect(emitted).not.toContain(rawKey);
    expect(emitted).not.toContain(newKey);
    expect(socket.emitted.some((entry) => entry.event === 'aiGateway.configChanged')).toBe(true);
  });

  it('returns validation_error field details for label, apiKey, and connectionIds errors', async () => {
    const runtime = await createTestRuntime();
    const { socket } = register(runtime);

    const emptyLabel = await socket.call('aiGateway.connection.create', {
      label: '   ',
      apiKey: 'key-12345678',
    });
    expect(emptyLabel).toEqual({
      ok: false,
      error: {
        code: 'validation_error',
        message: 'Label is required',
        details: { field: 'label', message: 'Label is required' },
      },
    });

    const emptyKey = await socket.call('aiGateway.connection.create', {
      label: 'Primary',
      apiKey: '  ',
    });
    expect(emptyKey).toMatchObject({
      ok: false,
      error: {
        code: 'validation_error',
        details: { field: 'apiKey', message: 'API key is required' },
      },
    });

    const first = expectOk<{ id: string }>(
      await socket.call('aiGateway.connection.create', {
        label: 'Primary',
        apiKey: 'key-12345678',
      })
    );
    const duplicate = await socket.call('aiGateway.connection.create', {
      label: ' PRIMARY ',
      apiKey: 'key-87654321',
    });
    expect(duplicate).toMatchObject({
      ok: false,
      error: {
        code: 'validation_error',
        details: { field: 'label', message: 'Label already exists' },
      },
    });

    const duplicateIds = await socket.call('aiGateway.precedence.set', {
      model: 'deepseek-v4.1-flash',
      connectionIds: [first.id, first.id],
    });
    expect(duplicateIds).toMatchObject({
      ok: false,
      error: {
        code: 'validation_error',
        details: { field: 'connectionIds', message: 'Connection IDs must be unique' },
      },
    });

    const unknownId = await socket.call('aiGateway.precedence.set', {
      model: 'deepseek-v4.1-flash',
      connectionIds: ['missing'],
    });
    expect(unknownId).toMatchObject({
      ok: false,
      error: {
        code: 'validation_error',
        details: { field: 'connectionIds' },
      },
    });

    const wrongType = await socket.call('aiGateway.connection.create', {
      label: 42,
      apiKey: 'key-12345678',
    });
    expect(wrongType).toMatchObject({
      ok: false,
      error: { code: 'validation_error', details: { field: 'label' } },
    });

    const invalidSnapshot = await socket.call('aiGateway.snapshot', { extra: true });
    expect(invalidSnapshot).toMatchObject({ ok: false, error: { code: 'validation_error' } });

    const missingId = await socket.call('aiGateway.connection.rename', {
      id: 'missing',
      label: 'New',
    });
    expect(missingId).toMatchObject({ ok: false, error: { code: 'not_found' } });

    const missingDelete = await socket.call('aiGateway.connection.delete', { id: 'missing' });
    expect(missingDelete).toMatchObject({ ok: false, error: { code: 'not_found' } });

    const missingCheck = await socket.call('aiGateway.connection.checkKey', { id: 'missing' });
    expect(missingCheck).toMatchObject({ ok: false, error: { code: 'not_found' } });

    const invalidCheck = await socket.call('aiGateway.connection.checkKey', { id: 42 });
    expect(invalidCheck).toMatchObject({ ok: false, error: { code: 'validation_error' } });
  });

  it('applies precedence across catalog models and returns validation errors without leaking keys', async () => {
    const home = await fs.mkdtemp(join(tmpdir(), 'ai-gateway-socket-apply-'));
    const runtime = createAIGateway({
      machineId: 'machine-socket-apply',
      homeDir: home,
      port: 0,
      log: () => undefined,
      fetchRawModelCatalog: async () => [
        {
          id: 'deepseek-v4.1-flash',
          modelID: 'deepseek-v4.1-flash',
          providerID: 'opencode-go',
          name: 'DeepSeek V4.1 Flash',
          variants: [],
        },
        {
          id: 'gpt-5.6-luna',
          modelID: 'gpt-5.6-luna',
          providerID: 'opencode-go',
          name: 'GPT 5.6 Luna',
          variants: [],
        },
      ],
    });
    cleanups.push(async () => {
      await runtime.stop();
      await fs.rm(home, { recursive: true, force: true });
    });
    const { socket } = register(runtime);
    const rawA = 'sk-socket-apply-secret-A-1111';
    const rawB = 'sk-socket-apply-secret-B-2222';
    const a = expectOk<{ id: string }>(
      await socket.call('aiGateway.connection.create', { label: 'A', apiKey: rawA })
    );
    const b = expectOk<{ id: string }>(
      await socket.call('aiGateway.connection.create', { label: 'B', apiKey: rawB })
    );
    expectOk(
      await socket.call('aiGateway.precedence.set', {
        model: 'deepseek-v4.1-flash',
        connectionIds: [a.id, b.id],
      })
    );

    const applied = await socket.call('aiGateway.precedence.apply', {
      sourceBaseModel: 'deepseek-v4.1-flash',
      sourceConnectionIds: [a.id, b.id],
      targetBaseModels: ['gpt-5.6-luna'],
    });
    expect(applied).toEqual({
      ok: true,
      data: { sourceBaseModel: 'deepseek-v4.1-flash', updatedBaseModels: ['gpt-5.6-luna'] },
    });
    const models = expectOk<{ models: { baseModel: string; connectionIds: string[] }[] }>(
      await socket.call('aiGateway.models.list', {})
    );
    expect(
      models.models.find((model) => model.baseModel === 'gpt-5.6-luna')?.connectionIds
    ).toEqual([a.id, b.id]);

    const stale = await socket.call('aiGateway.precedence.apply', {
      sourceBaseModel: 'deepseek-v4.1-flash',
      sourceConnectionIds: [b.id, a.id],
      targetBaseModels: ['gpt-5.6-luna'],
    });
    expect(stale).toEqual({
      ok: false,
      error: {
        code: 'validation_error',
        message: 'Source model precedence changed. Review the current order and try again.',
      },
    });
    const unknownTarget = await socket.call('aiGateway.precedence.apply', {
      sourceBaseModel: 'deepseek-v4.1-flash',
      sourceConnectionIds: [a.id, b.id],
      targetBaseModels: ['missing'],
    });
    expect(unknownTarget).toEqual({
      ok: false,
      error: {
        code: 'validation_error',
        message: 'Target model missing is not in the model catalog',
      },
    });
    const invalidPayload = await socket.call('aiGateway.precedence.apply', {
      sourceBaseModel: 42,
    });
    expect(invalidPayload).toMatchObject({ ok: false, error: { code: 'validation_error' } });

    const serialized = JSON.stringify({ applied, models, stale, emitted: socket.emitted });
    expect(serialized).not.toContain(rawA);
    expect(serialized).not.toContain(rawB);
  });

  it('never includes the gateway token in snapshots, acks, or pushes', async () => {
    const home = await fs.mkdtemp(join(tmpdir(), 'ai-gateway-socket-token-'));
    const runtime = createAIGateway({
      machineId: 'machine-socket-token',
      homeDir: home,
      port: 0,
      log: () => undefined,
      fetchRawModelCatalog: async () => [],
    });
    cleanups.push(async () => {
      await runtime.stop();
      await fs.rm(home, { recursive: true, force: true });
    });
    await runtime.start();
    const { socket } = register(runtime);
    const token = (
      await fs.readFile(aiGatewayTokenPath('machine-socket-token', home), 'utf8')
    ).trim();
    expect(token.length).toBeGreaterThan(0);

    const created = expectOk<{ id: string }>(
      await socket.call('aiGateway.connection.create', {
        label: 'Primary',
        apiKey: 'key-socket-token-1234',
      })
    );
    const snapshot = await socket.call('aiGateway.snapshot', {});
    const models = await socket.call('aiGateway.models.list', {});
    expect(snapshot.ok).toBe(true);
    expect(JSON.stringify({ created, snapshot, models, emitted: socket.emitted })).not.toContain(
      token
    );
  });

  it('acks checkKey success and null through the runtime contract', async () => {
    const entry: KeyCheckEntryView = {
      connectionId: 'c1',
      status: 'valid',
      startedAt: '2026-01-01T00:00:00.000Z',
      checkedAt: '2026-01-01T00:00:01.000Z',
      httpStatus: 200,
      reason: 'Key accepted',
    };
    const checkConnectionKey = vi.fn().mockResolvedValueOnce(entry).mockResolvedValueOnce(null);
    const fakeRuntime = {
      subscribe: vi.fn(() => () => undefined),
      checkConnectionKey,
    } as unknown as AIGatewayRuntime;
    const { socket } = register(fakeRuntime);

    expect(await socket.call('aiGateway.connection.checkKey', { id: 'c1' })).toEqual({
      ok: true,
      data: entry,
    });
    expect(checkConnectionKey).toHaveBeenNthCalledWith(1, { id: 'c1' });
    expect(await socket.call('aiGateway.connection.checkKey', { id: 'c2' })).toEqual({
      ok: true,
      data: null,
    });
    expect(checkConnectionKey).toHaveBeenNthCalledWith(2, { id: 'c2' });
  });

  it('returns internal_error for every event when the runtime is missing', async () => {
    const { socket } = register(undefined);
    for (const [event, payload] of [
      ['aiGateway.snapshot', {}],
      ['aiGateway.models.list', {}],
      ['aiGateway.usage.get', {}],
      ['aiGateway.connection.create', { label: 'A', apiKey: 'key-12345678' }],
      ['aiGateway.connection.rename', { id: 'x', label: 'B' }],
      ['aiGateway.connection.replaceKey', { id: 'x', apiKey: 'key-12345678' }],
      ['aiGateway.connection.setEnabled', { id: 'x', enabled: true }],
      ['aiGateway.connection.delete', { id: 'x' }],
      ['aiGateway.connection.checkKey', { id: 'x' }],
      ['aiGateway.precedence.set', { model: 'm', connectionIds: [] }],
      [
        'aiGateway.precedence.apply',
        { sourceBaseModel: 'm', sourceConnectionIds: [], targetBaseModels: [] },
      ],
    ] as const) {
      const ack = await socket.call(event, payload);
      expect(ack, event).toEqual({
        ok: false,
        error: {
          code: 'internal_error',
          message: 'AI Gateway runtime is not available',
        },
      });
    }
    expect(socket.emitted).toEqual([]);
  });

  it('forwards push events and unsubscribes on cleanup', () => {
    let listener: ((event: AIGatewayPushEvent) => void) | undefined;
    const unsubscribe = vi.fn(() => {
      listener = undefined;
    });
    const fakeRuntime = {
      subscribe: vi.fn((next: (event: AIGatewayPushEvent) => void) => {
        listener = next;
        return unsubscribe;
      }),
    } as unknown as AIGatewayRuntime;
    const { socket, cleanup } = register(fakeRuntime);
    expect(fakeRuntime.subscribe).toHaveBeenCalledTimes(1);

    const failover: FailoverEventView = {
      id: 'event-1',
      at: '2026-01-01T00:00:00.000Z',
      model: 'deepseek-v4.1-flash',
      fromConnectionId: 'a',
      fromLabel: 'A',
      toConnectionId: 'b',
      toLabel: 'B',
      kind: 'rate_limit',
    };
    listener?.({ name: 'aiGateway.failover', data: failover });
    listener?.({
      name: 'aiGateway.connectionStatus',
      data: { connectionId: 'a', health: 'cooling_down' },
    });
    listener?.({ name: 'aiGateway.gatewayStatus', data: { state: 'ready', port: 1234 } });
    listener?.({ name: 'aiGateway.configChanged', data: {} });
    const summary: TrafficSummaryView = {
      total: 1,
      firstAttemptSuccess: 1,
      failoverSuccess: 0,
      failed: 0,
    };
    const entry: TrafficEntryView = {
      id: 'traffic-1',
      at: '2026-01-01T00:00:01.000Z',
      model: 'deepseek-v4.1-flash',
      outcome: 'success',
      attempts: [{ connectionId: 'a', label: 'A', status: 200 }],
      httpStatus: 200,
      latencyMs: 12,
    };
    listener?.({ name: 'aiGateway.traffic', data: { summary, entry } });
    const rotation: KeyRotationEventView = {
      id: 'rotation-1',
      at: '2026-01-01T00:00:02.000Z',
      model: 'deepseek-v4.1-flash',
      connectionId: 'a',
      connectionLabel: 'A',
      failureKind: 'rate_limit',
      retryTargetConnectionId: 'b',
      retryTargetLabel: 'B',
      outcome: 'success',
    };
    listener?.({ name: 'aiGateway.keyRotation', data: { total: 1, event: rotation } });
    const check: KeyCheckEntryView = {
      connectionId: 'a',
      status: 'valid',
      startedAt: '2026-01-01T00:00:03.000Z',
      checkedAt: '2026-01-01T00:00:04.000Z',
      httpStatus: 200,
      reason: 'Key accepted',
    };
    listener?.({ name: 'aiGateway.keyCheck', data: { connectionId: 'a', check } });
    listener?.({ name: 'aiGateway.keyCheck', data: { connectionId: 'a', check: null } });
    expect(socket.emitted).toEqual([
      { event: 'aiGateway.failover', data: failover },
      {
        event: 'aiGateway.connectionStatus',
        data: { connectionId: 'a', health: 'cooling_down' },
      },
      { event: 'aiGateway.gatewayStatus', data: { state: 'ready', port: 1234 } },
      { event: 'aiGateway.configChanged', data: {} },
      { event: 'aiGateway.traffic', data: { summary, entry } },
      { event: 'aiGateway.keyRotation', data: { total: 1, event: rotation } },
      { event: 'aiGateway.keyCheck', data: { connectionId: 'a', check } },
      { event: 'aiGateway.keyCheck', data: { connectionId: 'a', check: null } },
    ]);

    cleanup();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(socket.handlers.size).toBe(0);
    listener?.({ name: 'aiGateway.configChanged', data: {} });
    expect(socket.emitted).toHaveLength(8);
    cleanup();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});

describe('aiGateway.usage.get', () => {
  it('acks the usage report and never returns raw keys', async () => {
    const requests: { method: string; url: string; authorization?: string | undefined }[] = [];
    const server = createServer((req, res) => {
      requests.push({
        method: req.method ?? '',
        url: req.url ?? '',
        authorization: req.headers.authorization,
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ usage: { rolling: { status: 'ok', percent: 30 } } }));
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
    const home = await fs.mkdtemp(join(tmpdir(), 'ai-gateway-socket-usage-'));
    const runtime = createAIGateway({
      machineId: 'machine-socket-usage',
      homeDir: home,
      upstreamBaseUrl: `http://127.0.0.1:${address.port}`,
      port: 0,
      log: () => undefined,
      fetchRawModelCatalog: async () => [],
    });
    cleanups.push(async () => {
      await runtime.stop();
      await fs.rm(home, { recursive: true, force: true });
    });
    const rawKey = 'sk-socket-usage-secret-1234';
    const connection = await runtime.createConnection({ label: 'Primary', apiKey: rawKey });
    const { socket } = register(runtime);

    const ack = await socket.call('aiGateway.usage.get', {});

    expect(ack).toEqual({
      ok: true,
      data: {
        fetchedAt: expect.any(String),
        providers: [
          {
            providerId: 'opencode-go',
            label: 'OpenCode Go',
            connections: [
              {
                connectionId: connection.id,
                label: 'Primary',
                enabled: true,
                status: 'ok',
                httpStatus: 200,
                meters: [{ name: 'rolling', status: 'ok', percent: 30 }],
              },
            ],
          },
        ],
      },
    });
    expect(requests).toEqual([
      { method: 'GET', url: '/v1/usage', authorization: `Bearer ${rawKey}` },
    ]);
    expect(JSON.stringify(ack)).not.toContain(rawKey);

    const invalid = await socket.call('aiGateway.usage.get', { extra: true });
    expect(invalid).toMatchObject({ ok: false, error: { code: 'validation_error' } });
  });
});
