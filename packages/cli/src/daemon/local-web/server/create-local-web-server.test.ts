import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { get, type IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ConvexError } from 'convex/values';
import { io as ioClient } from 'socket.io-client';
import { describe, expect, it, vi } from 'vitest';

import { startLocalWebServer } from './create-local-web-server.js';
import { getVersion } from '../../../version.js';
import { createLogRepository, openLogDatabase } from '../../infrastructure/repository/log/index.js';
import { createPersistenceStore } from '../../infrastructure/repository/persistence/index.js';

function tempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'v2-local-web-'));
  return join(dir, 'events.sqlite');
}

function tempClientDistDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'v2-local-web-client-'));
  writeFileSync(join(dir, 'index.html'), '<div id="root"></div>');
  return dir;
}

function httpGet(
  url: string,
  headers: IncomingHttpHeaders = {}
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    get(url, { headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 0,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    }).on('error', reject);
  });
}

function connectSocket(client: ReturnType<typeof ioClient>, timeoutMs = 5_000): Promise<void> {
  return Promise.race([
    new Promise<void>((resolve, reject) => {
      client.on('connect', () => resolve());
      client.on('connect_error', reject);
    }),
    new Promise<void>((_, reject) =>
      setTimeout(() => reject(new Error('Socket.IO connect timed out')), timeoutMs)
    ),
  ]);
}

describe('startLocalWebServer', () => {
  it('serves the SPA at GET / without a token', async () => {
    const server = await startLocalWebServer(
      { host: '127.0.0.1' },
      { clientDistDir: tempClientDistDir() }
    );
    try {
      const { status, body } = await httpGet(`http://127.0.0.1:${server.port}/`);
      expect(status).toBe(200);
      expect(body).toContain('<div id="root">');
      expect(body).not.toContain('"error":"not_found"');
    } finally {
      await server.stop();
    }
  });

  it('binds 127.0.0.1 and serves /health without a token', async () => {
    const server = await startLocalWebServer({ host: '127.0.0.1' });
    try {
      const { status, body } = await httpGet(`http://127.0.0.1:${server.port}/health`);
      expect(status).toBe(200);
      expect(JSON.parse(body)).toEqual({
        status: 'ok',
        service: 'v2-local-web',
        version: getVersion(),
        pid: process.pid,
      });
    } finally {
      await server.stop();
    }
  });

  it('releases the bound port after stop so the same port can be reused', async () => {
    const first = await startLocalWebServer({ host: '127.0.0.1', port: 0 });
    const { port } = first;

    await expect(first.stop()).resolves.toBeUndefined();

    const second = await startLocalWebServer({ host: '127.0.0.1', port });
    try {
      expect(second.port).toBe(port);
      const { status } = await httpGet(`http://127.0.0.1:${port}/health`);
      expect(status).toBe(200);
    } finally {
      await second.stop();
    }
  });

  it('rejects non-localhost host', async () => {
    await expect(startLocalWebServer({ host: '0.0.0.0' as '127.0.0.1' })).rejects.toThrow(
      'local-web must bind to 127.0.0.1 only'
    );
  });

  it('serves harness history from persistence without a token header or query', async () => {
    const store = createPersistenceStore(tempDbPath());
    const line = {
      type: 'harness.stream' as const,
      harness: 'h1',
      stream: 'stdout' as const,
      line: 'historical',
      timestamp: 42,
    };
    store.append(line);

    const server = await startLocalWebServer({ host: '127.0.0.1' }, { persistence: store });
    try {
      const base = `http://127.0.0.1:${server.port}/api/harness/history?harness=h1`;
      await expect(httpGet(base)).resolves.toMatchObject({ status: 200 });
      const { status, body } = await httpGet(base);
      expect(status).toBe(200);
      expect(JSON.parse(body)).toEqual({ lines: [line] });
      await expect(httpGet(base, { authorization: 'Bearer stale-token' })).resolves.toMatchObject({
        status: 200,
      });
      await expect(httpGet(`${base}&token=stale-token`)).resolves.toMatchObject({ status: 200 });
    } finally {
      await server.stop();
      store.close();
    }
  });

  it('serves /events/harness-stream without a token', async () => {
    const server = await startLocalWebServer({ host: '127.0.0.1' });
    const result = await new Promise<number>((resolve, reject) => {
      const req = get(`http://127.0.0.1:${server.port}/events/harness-stream`, (res) => {
        resolve(res.statusCode ?? 0);
        req.destroy();
      });
      req.on('error', (error) => {
        if (error.message.includes('socket hang up')) return;
        reject(error);
      });
    });
    await server.stop();
    expect(result).toBe(200);
  });

  it('delivers harness.stream events over SSE without a token', async () => {
    const server = await startLocalWebServer({ host: '127.0.0.1' });
    const event = {
      type: 'harness.stream' as const,
      harness: 'h1',
      stream: 'stdout' as const,
      line: 'live',
      timestamp: 99,
    };

    const received = await new Promise<string>((resolve, reject) => {
      const req = get(`http://127.0.0.1:${server.port}/events/harness-stream`, (res) => {
        let data = '';
        let published = false;
        res.on('data', (chunk) => {
          data += chunk.toString('utf8');
          if (!published) {
            published = true;
            server.streamHub.publish(event);
          }
          if (data.includes('data: ')) {
            req.destroy();
            resolve(data);
          }
        });
        res.on('error', reject);
      });
      req.on('error', reject);
    });

    await server.stop();

    expect(received).toContain(`data: ${JSON.stringify(event)}`);
  }, 10_000);

  it('rejects log viewer reads without both time bounds before any query runs', async () => {
    const db = openLogDatabase(join(tmpdir(), `logs-${randomUUID()}.sqlite`));
    const logRepo = createLogRepository(db);
    const listDimensions = vi.spyOn(logRepo, 'listDimensions');
    const queryHistory = vi.spyOn(logRepo, 'queryHistory');
    const server = await startLocalWebServer({ host: '127.0.0.1', port: 0 }, { logRepo });
    const client = ioClient(`http://127.0.0.1:${server.port}`, { transports: ['websocket'] });
    try {
      await connectSocket(client);
      await expect(
        client.emitWithAck('logs.dimensions', { chatroomId: 'room1' })
      ).resolves.toMatchObject({ ok: false, error: { code: 'validation_error' } });
      await expect(
        client.emitWithAck('logs.history', { chatroomId: 'room1' })
      ).resolves.toMatchObject({ ok: false, error: { code: 'validation_error' } });
      await expect(
        client.emitWithAck('logs.dimensions', {
          chatroomId: 'room1',
          fromTimestamp: 1000,
          toTimestamp: 2000,
        })
      ).resolves.toEqual({ ok: true, data: { roles: [], harnesses: [] } });
      await expect(
        client.emitWithAck('logs.history', {
          chatroomId: 'room1',
          fromTimestamp: 1000,
          toTimestamp: 2000,
        })
      ).resolves.toEqual({ ok: true, data: { entries: [] } });
      expect(listDimensions).toHaveBeenCalledTimes(1);
      expect(queryHistory).toHaveBeenCalledTimes(1);
    } finally {
      client.close();
      await server.stop();
      db.close();
    }
  });

  it('responds to health.get over socket.io without auth', async () => {
    const server = await startLocalWebServer({ host: '127.0.0.1' });
    const client = ioClient(`http://127.0.0.1:${server.port}`, {
      transports: ['websocket'],
    });
    try {
      await connectSocket(client);
      const ack = await client.emitWithAck('health.get');
      expect(ack).toEqual({
        ok: true,
        data: { status: 'ok', service: 'v2-local-web', port: server.port },
      });
    } finally {
      client.close();
      await server.stop();
    }
  });

  it('ignores stale socket auth tokens and accepts loopback connections', async () => {
    const server = await startLocalWebServer({ host: '127.0.0.1' });
    const client = ioClient(`http://127.0.0.1:${server.port}`, {
      transports: ['websocket'],
      auth: { token: 'stale-token' },
    });
    try {
      await connectSocket(client);
      await expect(client.emitWithAck('health.get')).resolves.toMatchObject({ ok: true });
    } finally {
      client.close();
      await server.stop();
    }
  });

  it('routes aiGateway snapshot and push events over Socket.IO', async () => {
    let listener: ((event: { name: string; data: unknown }) => void) | undefined;
    const snapshot = {
      gateway: { state: 'ready' as const, port: 4100 },
      enabled: false,
      connections: [],
      statuses: [],
      failoverEvents: [],
      traffic: {
        summary: { total: 0, firstAttemptSuccess: 0, failoverSuccess: 0, failed: 0 },
        recent: [],
      },
    };
    const aiGateway = {
      getSnapshot: () => snapshot,
      subscribe: (next: (event: { name: string; data: unknown }) => void) => {
        listener = next;
        return () => {
          listener = undefined;
        };
      },
    };
    const server = await startLocalWebServer(
      { host: '127.0.0.1', port: 0 },
      { aiGateway: aiGateway as never }
    );
    const client = ioClient(`http://127.0.0.1:${server.port}`, {
      transports: ['websocket'],
    });
    try {
      await connectSocket(client);
      await expect(client.emitWithAck('aiGateway.snapshot', {})).resolves.toEqual({
        ok: true,
        data: snapshot,
      });
      const pushed = new Promise<unknown>((resolve) => {
        client.once('aiGateway.configChanged', resolve);
      });
      listener?.({ name: 'aiGateway.configChanged', data: {} });
      await expect(pushed).resolves.toEqual({});

      const traffic = {
        summary: { total: 1, firstAttemptSuccess: 1, failoverSuccess: 0, failed: 0 },
        entry: {
          id: 'traffic-1',
          at: '2026-01-01T00:00:01.000Z',
          model: 'deepseek-v4.1-flash',
          outcome: 'success',
          attempts: [{ connectionId: 'a', label: 'A', status: 200 }],
          httpStatus: 200,
          latencyMs: 12,
        },
      };
      const pushedTraffic = new Promise<unknown>((resolve) => {
        client.once('aiGateway.traffic', resolve);
      });
      listener?.({ name: 'aiGateway.traffic', data: traffic });
      await expect(pushedTraffic).resolves.toEqual(traffic);
    } finally {
      client.close();
      await server.stop();
    }
  });

  it('routes cli handoff and includes gateway debug state over Socket.IO', async () => {
    const gateway = {
      handoff: vi.fn(async (args: unknown) => ({ success: true, args })),
      taskRead: vi.fn(async (args: unknown) => ({
        taskId: 'task-1',
        status: 'in_progress' as const,
        content: 'read',
        args,
      })),
      debugState: () => ({ port: 1234, logs: [{ timestamp: 1, message: 'gateway' }] }),
    };
    const server = await startLocalWebServer(
      { host: '127.0.0.1', port: 0 },
      {
        debugState: async (chatroomId) => ({ chatroomId, state: 'diagnostic' }),
        cliGateway: gateway,
      }
    );
    const client = ioClient(`http://127.0.0.1:${server.port}`, {
      transports: ['websocket'],
    });
    const payload = {
      sessionId: 'session-1',
      chatroomId: 'room-1',
      senderRole: 'planner',
      content: 'handoff',
      targetRole: 'user',
    };
    try {
      await connectSocket(client);
      await expect(client.emitWithAck('cli.handoff', payload)).resolves.toEqual({
        ok: true,
        data: { success: true, args: payload },
      });
      expect(gateway.handoff).toHaveBeenCalledWith(payload);
      await expect(
        client.emitWithAck('daemon.debug.state', { chatroomId: 'room-1' })
      ).resolves.toEqual({
        ok: true,
        data: {
          chatroomId: 'room-1',
          state: 'diagnostic',
          cliGateway: { port: 1234, logs: [{ timestamp: 1, message: 'gateway' }] },
        },
      });
    } finally {
      client.close();
      await server.stop();
    }
  });

  it('preserves gateway server error metadata in the socket acknowledgement', async () => {
    const gateway = {
      handoff: vi.fn(async () => {
        throw new ConvexError({ code: 'AUTH_FAILED', message: 'not authorized' });
      }),
      taskRead: vi.fn(async () => {
        throw new ConvexError({ code: 'AUTH_FAILED', message: 'not authorized' });
      }),
      debugState: () => ({ port: 1234, logs: [] }),
    };
    const server = await startLocalWebServer(
      { host: '127.0.0.1', port: 0 },
      { cliGateway: gateway }
    );
    const client = ioClient(`http://127.0.0.1:${server.port}`, {
      transports: ['websocket'],
    });
    try {
      await connectSocket(client);
      await expect(
        client.emitWithAck('cli.handoff', { chatroomId: 'room-1', senderRole: 'planner' })
      ).resolves.toEqual({
        ok: false,
        error: {
          code: 'AUTH_FAILED',
          message: 'not authorized',
          details: { code: 'AUTH_FAILED', message: 'not authorized' },
        },
      });
    } finally {
      client.close();
      await server.stop();
    }
  });

  it('responds to daemon.debug.state with the requested chatroom', async () => {
    const server = await startLocalWebServer(
      { host: '127.0.0.1' },
      {
        debugState: async (chatroomId) => ({ chatroomId, state: 'diagnostic' }),
      }
    );
    const client = ioClient(`http://127.0.0.1:${server.port}`, {
      transports: ['websocket'],
    });
    try {
      await connectSocket(client);
      const ack = await client.emitWithAck('daemon.debug.state', {
        chatroomId: 'room-1',
      });
      expect(ack).toEqual({
        ok: true,
        data: { chatroomId: 'room-1', state: 'diagnostic' },
      });
    } finally {
      client.close();
      await server.stop();
    }
  });

  it('routes cli.taskRead and rejects a malformed payload', async () => {
    const gateway = {
      handoff: vi.fn(async () => ({ success: true })),
      taskRead: vi.fn(async (args: unknown) => ({
        taskId: 'task-1',
        status: 'in_progress' as const,
        content: 'read',
        args,
      })),
      debugState: () => ({ port: 1234, logs: [] }),
    };
    const server = await startLocalWebServer(
      { host: '127.0.0.1', port: 0 },
      { cliGateway: gateway }
    );
    const client = ioClient(`http://127.0.0.1:${server.port}`, {
      transports: ['websocket'],
    });
    const payload = {
      sessionId: 'session-1',
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
    };
    try {
      await connectSocket(client);
      await expect(client.emitWithAck('cli.taskRead', payload)).resolves.toEqual({
        ok: true,
        data: { taskId: 'task-1', status: 'in_progress', content: 'read', args: payload },
      });
      expect(gateway.taskRead).toHaveBeenCalledWith(payload);
      await expect(
        client.emitWithAck('cli.taskRead', { chatroomId: 'room-1' })
      ).resolves.toMatchObject({
        ok: false,
        error: { code: 'validation_error', message: 'Invalid request payload' },
      });
      expect(gateway.taskRead).toHaveBeenCalledTimes(1);
    } finally {
      client.close();
      await server.stop();
    }
  });

  it('stop resolves while a Socket.IO client is connected', async () => {
    const server = await startLocalWebServer({ host: '127.0.0.1', port: 0 });
    const client = ioClient(`http://127.0.0.1:${server.port}`, {
      transports: ['websocket'],
    });
    try {
      await connectSocket(client);
      await expect(server.stop()).resolves.toBeUndefined();
    } finally {
      client.close();
    }
  });
});
