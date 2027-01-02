import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import type { IncomingHttpHeaders, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createAIGateway } from './ai-gateway-runtime.js';
import type { AIGatewayRuntime } from './ai-gateway-runtime.js';
import { aiGatewayTokenPath } from '../config/paths.js';
import type { AIGatewayPushEvent } from '../types.js';

interface RecordedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

type FixtureHandler = (req: RecordedRequest, res: ServerResponse) => void | Promise<void>;

interface FixtureServer {
  port: number;
  url: string;
  requests: RecordedRequest[];
  close(): Promise<void>;
}

async function startFixture(handler: FixtureHandler): Promise<FixtureServer> {
  const requests: RecordedRequest[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const recorded: RecordedRequest = {
      method: req.method ?? '',
      url: req.url ?? '',
      headers: req.headers,
      body: Buffer.concat(chunks).toString('utf8'),
    };
    requests.push(recorded);
    try {
      await handler(recorded, res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end('fixture error');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fixture port failed');
  return {
    port: address.port,
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close() {
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}

let activeToken = '';

function postProxy(
  port: number,
  path: string,
  options: {
    token?: string | null;
    headers?: Record<string, string>;
    body?: string | Buffer;
  } = {}
): Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }> {
  const body = Buffer.isBuffer(options.body) ? options.body : Buffer.from(options.body ?? '{}');
  const token = options.token === undefined ? activeToken : options.token;
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token ? { 'x-chatroom-gateway-token': token } : {}),
          ...options.headers,
          'content-length': String(body.length),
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
    req.end(body);
  });
}

function jsonBody(buffer: Buffer): Record<string, unknown> {
  return JSON.parse(buffer.toString('utf8')) as Record<string, unknown>;
}

type TrafficPushEvent = Extract<AIGatewayPushEvent, { name: 'aiGateway.traffic' }>;

function trafficPushes(events: AIGatewayPushEvent[]): TrafficPushEvent[] {
  return events.filter((event): event is TrafficPushEvent => event.name === 'aiGateway.traffic');
}

type KeyRotationPushEvent = Extract<AIGatewayPushEvent, { name: 'aiGateway.keyRotation' }>;

function keyRotationPushes(events: AIGatewayPushEvent[]): KeyRotationPushEvent[] {
  return events.filter(
    (event): event is KeyRotationPushEvent => event.name === 'aiGateway.keyRotation'
  );
}

async function waitForCondition(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const EMPTY_TRAFFIC_SUMMARY = {
  total: 0,
  firstAttemptSuccess: 0,
  failoverSuccess: 0,
  failed: 0,
};

interface SetupResult {
  fixture: FixtureServer;
  runtime: AIGatewayRuntime;
  port: number;
  token: string;
  logs: string[];
  events: AIGatewayPushEvent[];
  cleanup(): Promise<void>;
}

const activeSetups: SetupResult[] = [];

async function setup(handler: FixtureHandler): Promise<SetupResult> {
  const fixture = await startFixture(handler);
  const home = await fs.mkdtemp(join(tmpdir(), 'ai-gateway-proxy-test-'));
  const logs: string[] = [];
  const events: AIGatewayPushEvent[] = [];
  const runtime = createAIGateway({
    machineId: 'machine-proxy',
    homeDir: home,
    upstreamBaseUrl: fixture.url,
    port: 0,
    log: (line) => logs.push(line),
    fetchRawModelCatalog: async () => [
      {
        id: 'deepseek-v4.1-flash',
        modelID: 'deepseek-v4.1-flash',
        providerID: 'opencode-go',
        name: 'DeepSeek V4.1 Flash',
        variants: [{ id: 'max' }],
      },
      {
        id: 'gemini-4-argon',
        modelID: 'gemini-4-argon',
        providerID: 'opencode-go',
        name: 'Gemini 4 Argon',
        variants: [],
      },
    ],
  });
  runtime.subscribe((event) => events.push(event));
  await runtime.start();
  const status = runtime.getStatus();
  if (status.state !== 'ready') throw new Error('gateway did not start');
  const tokenPath = aiGatewayTokenPath('machine-proxy', home);
  expect((await fs.stat(tokenPath)).mode & 0o777).toBe(0o600);
  const token = (await fs.readFile(tokenPath, 'utf8')).trim();
  expect(token.length).toBeGreaterThan(0);
  activeToken = token;
  const setupResult: SetupResult = {
    fixture,
    runtime,
    port: status.port,
    token,
    logs,
    events,
    async cleanup() {
      await runtime.stop();
      await fixture.close();
      await fs.rm(home, { recursive: true, force: true });
      activeToken = '';
    },
  };
  activeSetups.push(setupResult);
  return setupResult;
}

afterEach(async () => {
  while (activeSetups.length > 0) {
    const setupResult = activeSetups.pop();
    if (setupResult) await setupResult.cleanup();
  }
});

describe('AI Gateway proxy', () => {
  it('returns 401 for missing or wrong tokens first, then 503 gateway_disabled for a valid token while disabled', async () => {
    const { runtime, fixture, port, events, token } = await setup((_req, res) => {
      res.writeHead(200);
      res.end('ok');
    });
    expect(runtime.getSnapshot().enabled).toBe(false);
    expect(runtime.getRouting()).toBeUndefined();

    const missing = await postProxy(port, '/v1/chat/completions', {
      token: null,
      body: JSON.stringify({ model: 'deepseek-v4.1-flash', messages: [] }),
    });
    expect(missing.status).toBe(401);
    expect(jsonBody(missing.body)).toEqual({ error: 'unauthorized' });

    const wrong = await postProxy(port, '/v1/chat/completions', {
      token: `${token}-wrong`,
      body: JSON.stringify({ model: 'deepseek-v4.1-flash', messages: [] }),
    });
    expect(wrong.status).toBe(401);
    expect(jsonBody(wrong.body)).toEqual({ error: 'unauthorized' });
    expect(fixture.requests).toHaveLength(0);
    expect(trafficPushes(events)).toEqual([]);

    const post = await postProxy(port, '/v1/chat/completions', {
      body: JSON.stringify({ model: 'deepseek-v4.1-flash', messages: [] }),
    });
    expect(post.status).toBe(503);
    expect(jsonBody(post.body)).toEqual({
      error: {
        type: 'gateway_disabled',
        message: 'AI Gateway is disabled. Add a connection in the AI Gateway app to enable it.',
      },
    });

    const getResult = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port,
          path: '/v1/unknown',
          method: 'GET',
          headers: { 'x-chatroom-gateway-token': token },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }
      );
      req.on('error', reject);
      req.end();
    });
    expect(getResult).toBe(503);
    expect(fixture.requests).toHaveLength(0);
    expect(runtime.getSnapshot().failoverEvents).toEqual([]);
    expect(runtime.getSnapshot().traffic).toEqual({
      summary: EMPTY_TRAFFIC_SUMMARY,
      recent: [],
    });
    expect(trafficPushes(events)).toEqual([]);
  });

  it('records metadata-only traffic for a successful request and emits one push', async () => {
    const { runtime, fixture, port, logs, events } = await setup((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"answer":"secret-response-body"}');
    });
    const rawKey = 'key-success-secret-1234';
    const prompt = 'distinct prompt secret value 42';
    const rawSession = 'raw-session-id-abc';
    const callerHeader = 'Bearer caller-secret-header';
    const connection = await runtime.createConnection({ label: 'Primary', apiKey: rawKey });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [connection.id],
    });

    const response = await postProxy(port, '/v1/chat/completions', {
      headers: {
        'x-opencode-session': rawSession,
        authorization: callerHeader,
      },
      body: JSON.stringify({
        model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    expect(response.status).toBe(200);
    expect(fixture.requests).toHaveLength(1);

    const snapshot = runtime.getSnapshot();
    expect(snapshot.traffic.summary).toEqual({
      total: 1,
      firstAttemptSuccess: 1,
      failoverSuccess: 0,
      failed: 0,
    });
    expect(snapshot.traffic.recent).toHaveLength(1);
    const entry = snapshot.traffic.recent[0]!;
    expect(entry).toMatchObject({
      model: 'deepseek-v4.1-flash',
      sessionKey: createHash('sha256').update(rawSession).digest('hex'),
      outcome: 'success',
      attempts: [{ connectionId: connection.id, label: 'Primary', status: 200 }],
      httpStatus: 200,
    });
    expect(entry.id).toEqual(expect.any(String));
    expect(entry.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(entry.latencyMs).toBeGreaterThanOrEqual(0);
    expect(entry).not.toHaveProperty('failureKind');

    const pushes = trafficPushes(events);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]?.data).toEqual({ summary: snapshot.traffic.summary, entry });

    const serialized = JSON.stringify({ snapshot, events: pushes });
    for (const secret of [rawKey, prompt, rawSession, 'secret-response-body', callerHeader]) {
      expect(serialized).not.toContain(secret);
    }
    const combinedLogs = logs.join('\n');
    for (const forbidden of [rawKey, prompt, rawSession, 'secret-response-body']) {
      expect(combinedLogs).not.toContain(forbidden);
    }
  });

  it('records failover_success with attempted connections in order', async () => {
    const { runtime, port } = await setup((req, res) => {
      if (req.headers.authorization === 'Bearer key-A-traffic-failover') {
        res.writeHead(429, { 'content-type': 'application/json' });
        res.end('{"error":{"type":"rate_limit_error"}}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-traffic-failover' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-traffic-failover' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });

    const response = await postProxy(port, '/v1/chat/completions', {
      headers: { 'x-opencode-session': 'session-failover-traffic' },
      body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
    });
    expect(response.status).toBe(200);

    const traffic = runtime.getSnapshot().traffic;
    expect(traffic.summary).toEqual({
      total: 1,
      firstAttemptSuccess: 0,
      failoverSuccess: 1,
      failed: 0,
    });
    const entry = traffic.recent[0]!;
    expect(entry).toMatchObject({
      model: 'deepseek-v4.1-flash',
      sessionKey: createHash('sha256').update('session-failover-traffic').digest('hex'),
      outcome: 'failover_success',
      attempts: [
        { connectionId: a.id, label: 'A', kind: 'rate_limit', status: 429 },
        { connectionId: b.id, label: 'B', status: 200 },
      ],
      httpStatus: 200,
    });
    expect(entry).not.toHaveProperty('failureKind');
  });

  it('records the newest 100 valid requests and keeps counting beyond the bound', async () => {
    const { runtime, port } = await setup((_req, res) => {
      res.writeHead(200);
      res.end('ok');
    });
    await runtime.createConnection({ label: 'Primary', apiKey: 'key-cap-1111' });

    for (let index = 0; index < 101; index += 1) {
      const response = await postProxy(port, '/v1/chat/completions', {
        body: JSON.stringify({ model: `model-${index}` }),
      });
      expect(response.status).toBe(400);
    }

    const traffic = runtime.getSnapshot().traffic;
    expect(traffic.summary).toEqual({
      total: 101,
      firstAttemptSuccess: 0,
      failoverSuccess: 0,
      failed: 101,
    });
    expect(traffic.recent).toHaveLength(100);
    expect(traffic.recent[0]?.model).toBe('model-100');
    expect(traffic.recent.at(-1)?.model).toBe('model-1');
  });

  it('rejects missing, wrong, or stale tokens with 401 before route, method, body, upstream, or traffic', async () => {
    const { runtime, fixture, port, logs, events, token } = await setup((_req, res) => {
      res.writeHead(200);
      res.end('ok');
    });
    const connection = await runtime.createConnection({
      label: 'Primary',
      apiKey: 'key-primary-auth',
    });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [connection.id],
    });

    const attempts: {
      token: string | null;
      path: string;
      body: string;
      headers?: Record<string, string>;
    }[] = [
      { token: null, path: '/v1/chat/completions', body: '{"model":"deepseek-v4.1-flash"}' },
      {
        token: null,
        headers: { 'x-chatroom-gateway-token': '' },
        path: '/v1/chat/completions',
        body: '{"model":"deepseek-v4.1-flash"}',
      },
      {
        token: 'wrong-token',
        path: '/v1/chat/completions',
        body: '{"model":"deepseek-v4.1-flash"}',
      },
      {
        token: null,
        path: '/v1/unknown',
        body: '{}',
      },
      { token: null, path: '/v1/chat/completions', body: '{"messages":[]}' },
      { token: 'stale-gateway-token-value', path: '/v1/chat/completions', body: 'not json' },
    ];
    for (const attempt of attempts) {
      const response = await postProxy(port, attempt.path, {
        token: attempt.token,
        ...(attempt.headers ? { headers: attempt.headers } : {}),
        body: attempt.body,
      });
      expect(response.status).toBe(401);
      expect(jsonBody(response.body)).toEqual({ error: 'unauthorized' });
    }

    const unauthenticatedGet = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        { host: '127.0.0.1', port, path: '/v1/chat/completions', method: 'GET' },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }
      );
      req.on('error', reject);
      req.end();
    });
    expect(unauthenticatedGet).toBe(401);

    expect(fixture.requests).toHaveLength(0);
    expect(runtime.getSnapshot().traffic).toEqual({
      summary: EMPTY_TRAFFIC_SUMMARY,
      recent: [],
    });
    expect(trafficPushes(events)).toEqual([]);

    const accepted = await postProxy(port, '/v1/chat/completions', {
      body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
    });
    expect(accepted.status).toBe(200);
    expect(fixture.requests).toHaveLength(1);
    expect(fixture.requests[0]?.headers.authorization).toBe('Bearer key-primary-auth');
    expect(fixture.requests[0]?.headers['x-chatroom-gateway-token']).toBeUndefined();
    expect(logs.join('\n')).not.toContain(token);
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain(token);
    expect(JSON.stringify(events)).not.toContain(token);
  });

  it('rejects unknown paths, non-POST methods, and missing models', async () => {
    const { runtime, port, fixture } = await setup((_req, res) => {
      res.writeHead(200);
      res.end('ok');
    });
    await runtime.createConnection({ label: 'Primary', apiKey: 'key-route-1111' });

    const unknown = await postProxy(port, '/v1/unknown', { body: '{}' });
    expect(unknown.status).toBe(404);
    expect(jsonBody(unknown.body)).toEqual({ error: 'not_found' });

    const missingModel = await postProxy(port, '/v1/chat/completions', {
      body: JSON.stringify({ messages: [] }),
    });
    expect(missingModel.status).toBe(400);
    expect(jsonBody(missingModel.body)).toEqual({
      error: { message: 'AI Gateway: model is missing or invalid', type: 'invalid_request' },
    });
    expect(fixture.requests).toHaveLength(0);

    const getResult = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port,
          path: '/v1/chat/completions',
          method: 'GET',
          headers: { 'x-chatroom-gateway-token': activeToken },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }
      );
      req.on('error', reject);
      req.end();
    });
    expect(getResult).toBe(404);

    const traversal = await postProxy(port, '/models/../../../../escape:generateContent', {
      body: '{"contents":[]}',
    });
    expect(traversal.status).toBe(404);
    expect(jsonBody(traversal.body)).toEqual({ error: 'not_found' });
    expect(fixture.requests).toHaveLength(0);
    expect(runtime.getSnapshot().traffic).toEqual({
      summary: EMPTY_TRAFFIC_SUMMARY,
      recent: [],
    });
  });

  it('pins a session, fails over on 429, rotates the failed connection to the bottom, and applies manual precedence edits to new sessions only', async () => {
    let aCalls = 0;
    const { runtime, fixture, port, logs, events } = await setup((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/usage') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            usage: {
              rolling: { status: 'ok' },
              weekly: { status: 'ok' },
              monthly: { status: 'ok' },
            },
          })
        );
        return;
      }
      const authorization = req.headers.authorization;
      if (authorization === 'Bearer key-A-aaaaaaaa' && aCalls === 0) {
        aCalls += 1;
        res.writeHead(429, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { type: 'rate_limit_error', message: 'slow down' } }));
        return;
      }
      const which = authorization === 'Bearer key-A-aaaaaaaa' ? 'A' : 'B';
      res.writeHead(200, { 'content-type': 'application/json', 'x-fixture-connection': which });
      res.end('{"ok":true}');
    });

    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-aaaaaaaa' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-bbbbbb' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });

    const rawBody =
      '{"model":"chatroom-local-ai-gateway/deepseek-v4.1-flash",   "messages":[{"role":"user","content":"hi"}]}';
    const request = (session: string) =>
      postProxy(port, '/v1/chat/completions', {
        headers: { 'x-opencode-session': session, 'user-agent': 'OpenCode/2.5.1' },
        body: rawBody,
      });

    const first = await request('session-1');
    expect(first.status).toBe(200);
    expect(first.headers['x-fixture-connection']).toBe('B');

    const postRequests = () => fixture.requests.filter((entry) => entry.method === 'POST');
    expect(postRequests()).toHaveLength(2);
    expect(postRequests()[0]?.headers.authorization).toBe('Bearer key-A-aaaaaaaa');
    expect(postRequests()[1]?.headers.authorization).toBe('Bearer key-B-bbbbbb');
    expect(postRequests()[0]?.headers['x-opencode-session']).toBe('session-1');
    expect(postRequests()[0]?.headers['x-chatroom-gateway-token']).toBeUndefined();
    expect(postRequests()[0]?.body).toBe(rawBody);
    expect(postRequests()[0]?.headers['user-agent']).toBe('OpenCode/2.5.1');

    const snapshot = runtime.getSnapshot();
    expect(snapshot.failoverEvents).toHaveLength(1);
    expect(snapshot.failoverEvents[0]).toMatchObject({
      model: 'deepseek-v4.1-flash',
      fromConnectionId: a.id,
      fromLabel: 'A',
      toConnectionId: b.id,
      toLabel: 'B',
      kind: 'rate_limit',
      sessionKey: createHash('sha256').update('session-1').digest('hex'),
    });
    expect(snapshot.statuses.find((entry) => entry.connectionId === a.id)).toMatchObject({
      health: 'error',
      lastFailureKind: 'rate_limit',
      lastFailureReason: 'HTTP 429',
    });
    expect(snapshot.statuses.find((entry) => entry.connectionId === b.id)).toEqual({
      connectionId: b.id,
      health: 'ready',
    });
    expect(events.some((event) => event.name === 'aiGateway.failover')).toBe(true);
    expect(events.some((event) => event.name === 'aiGateway.connectionStatus')).toBe(true);
    expect(events.some((event) => event.name === 'aiGateway.keyRotation')).toBe(true);
    expect(events.some((event) => event.name === 'aiGateway.configChanged')).toBe(true);
    expect(snapshot.keyRotations.total).toBe(1);
    expect(snapshot.keyRotations.recent[0]).toMatchObject({
      model: 'deepseek-v4.1-flash',
      connectionId: a.id,
      connectionLabel: 'A',
      failureKind: 'rate_limit',
      retryTargetConnectionId: b.id,
      retryTargetLabel: 'B',
      outcome: 'success',
      sessionKey: createHash('sha256').update('session-1').digest('hex'),
    });

    // The 429 moved A to the bottom of this model's stored precedence.
    const rotatedModels = await runtime.listModels();
    expect(
      rotatedModels.models.find((entry) => entry.baseModel === 'deepseek-v4.1-flash')?.connectionIds
    ).toEqual([b.id, a.id]);

    // Same session stays on B and does not call A again.
    const second = await request('session-1');
    expect(second.headers['x-fixture-connection']).toBe('B');
    expect(postRequests()).toHaveLength(3);
    expect(postRequests()[2]?.headers.authorization).toBe('Bearer key-B-bbbbbb');

    // A new session follows the rotated precedence and takes B.
    const sessionTwoFirst = await request('session-2');
    expect(sessionTwoFirst.headers['x-fixture-connection']).toBe('B');
    expect(postRequests()).toHaveLength(4);

    // Manual reorder restores A to the top. The active session-2 pin stays on B; a new session takes A.
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });
    const models = await runtime.listModels();
    expect(
      models.models.find((entry) => entry.baseModel === 'deepseek-v4.1-flash')?.connectionIds
    ).toEqual([a.id, b.id]);
    const sessionTwoSecond = await request('session-2');
    expect(sessionTwoSecond.headers['x-fixture-connection']).toBe('B');
    const sessionThree = await request('session-3');
    expect(sessionThree.headers['x-fixture-connection']).toBe('A');

    const combinedLogs = logs.join('\n');
    for (const secret of ['key-A-aaaaaaaa', 'key-B-bbbbbb', 'messages']) {
      expect(combinedLogs).not.toContain(secret);
    }
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain('key-A-aaaaaaaa');
    expect(JSON.stringify(runtime.getSnapshot())).not.toContain('key-B-bbbbbb');
  });

  it('streams SSE bytes and response headers unchanged', async () => {
    const { runtime, fixture, port } = await setup(async (_req, res) => {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        'x-opencode-billing-source': 'go',
        'x-ratelimit-remaining': '42',
        connection: 'keep-alive',
        'keep-alive': 'timeout=60',
      });
      const chunks = [
        'data: {"choices":[{"delta":{"content":"héllo"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":" wörld"}}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":4}}\n\n',
      ];
      for (const chunk of chunks) {
        res.write(chunk);
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      res.end();
    });

    const connection = await runtime.createConnection({
      label: 'Primary',
      apiKey: 'key-primary-1111',
    });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [connection.id],
    });

    const response = await postProxy(port, '/openai/v1/chat/completions', {
      body: JSON.stringify({ model: 'deepseek-v4.1-flash', stream: true }),
    });
    const expected = [
      'data: {"choices":[{"delta":{"content":"héllo"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":" wörld"}}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":4}}\n\n',
    ].join('');
    expect(response.status).toBe(200);
    expect(response.body.toString('utf8')).toBe(expected);
    expect(response.headers['content-type']).toBe('text/event-stream; charset=utf-8');
    expect(response.headers['cache-control']).toBe('no-cache');
    expect(response.headers['x-opencode-billing-source']).toBe('go');
    expect(response.headers['x-ratelimit-remaining']).toBe('42');
    expect(response.headers['keep-alive']).not.toBe('timeout=60');
    expect(response.headers['x-chatroom-gateway-token']).toBeUndefined();
    expect(fixture.requests[0]?.headers.authorization).toBe('Bearer key-primary-1111');
  });

  it('forwards all four protocol dialects with query strings and auth replacement', async () => {
    const { runtime, fixture, port } = await setup((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    const connection = await runtime.createConnection({
      label: 'Primary',
      apiKey: 'key-primary-dialects',
    });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [connection.id],
    });
    await runtime.setPrecedence({
      model: 'gemini-4-argon',
      connectionIds: [connection.id],
    });

    const requests: { path: string; body: string; expectedUrl: string }[] = [
      {
        path: '/v1/chat/completions',
        body: JSON.stringify({ model: 'deepseek-v4.1-flash', messages: [] }),
        expectedUrl: '/openai/v1/chat/completions',
      },
      {
        path: '/v1/responses',
        body: JSON.stringify({ model: 'deepseek-v4.1-flash', input: 'hi' }),
        expectedUrl: '/openai/v1/responses',
      },
      {
        path: '/v1/messages',
        body: JSON.stringify({ model: 'deepseek-v4.1-flash', max_tokens: 10, messages: [] }),
        expectedUrl: '/anthropic/v1/messages',
      },
      {
        path: '/v1beta/models/gemini-4-argon:streamGenerateContent?alt=sse',
        body: '{"contents":[]}',
        expectedUrl: '/google/v1beta/models/gemini-4-argon:streamGenerateContent?alt=sse',
      },
    ];

    for (const entry of requests) {
      const response = await postProxy(port, entry.path, {
        headers: { 'x-api-key': 'caller-should-be-replaced' },
        body: entry.body,
      });
      expect(response.status).toBe(200);
    }

    expect(fixture.requests.map((entry) => entry.url)).toEqual(
      requests.map((entry) => entry.expectedUrl)
    );
    for (const recorded of fixture.requests) {
      expect(recorded.headers.authorization).toBe('Bearer key-primary-dialects');
      expect(recorded.headers['x-api-key']).toBeUndefined();
      expect(recorded.headers['x-chatroom-gateway-token']).toBeUndefined();
      expect(recorded.headers['content-type']).toBe('application/json');
    }
    expect(fixture.requests.map((entry) => entry.body)).toEqual(
      requests.map((entry) => entry.body)
    );
  });

  it('returns 400 gateway_unconfigured_model with zero upstream requests for unconfigured or disabled models', async () => {
    const { runtime, fixture, port } = await setup((_req, res) => {
      res.writeHead(200, {
        'content-type': 'application/json',
        'x-fixture-auth': 'connection',
      });
      res.end('{"configured":true}');
    });
    const connection = await runtime.createConnection({
      label: 'Primary',
      apiKey: 'key-primary-unconfigured',
    });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [connection.id],
    });

    const unconfigured = await postProxy(port, '/v1/chat/completions', {
      headers: { authorization: 'Bearer caller-key' },
      body: JSON.stringify({ model: 'other-model', messages: [] }),
    });
    expect(unconfigured.status).toBe(400);
    expect(jsonBody(unconfigured.body)).toEqual({
      error: {
        type: 'gateway_unconfigured_model',
        message:
          'AI Gateway model other-model has no enabled connection. Add a connection in the AI Gateway app to route this model.',
        model: 'other-model',
      },
    });
    expect(fixture.requests).toHaveLength(0);

    const prefixedUnconfigured = await postProxy(port, '/v1/chat/completions', {
      body: JSON.stringify({
        model: 'chatroom-local-ai-gateway/other-model',
        messages: [],
      }),
    });
    expect(prefixedUnconfigured.status).toBe(400);
    expect(jsonBody(prefixedUnconfigured.body)).toMatchObject({
      error: { type: 'gateway_unconfigured_model', model: 'other-model' },
    });
    expect(fixture.requests).toHaveLength(0);

    await runtime.setConnectionEnabled({ id: connection.id, enabled: false });
    const disabled = await postProxy(port, '/v1/chat/completions', {
      headers: { authorization: 'Bearer caller-key' },
      body: JSON.stringify({
        model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
        messages: [],
      }),
    });
    expect(disabled.status).toBe(400);
    expect(jsonBody(disabled.body)).toEqual({
      error: {
        type: 'gateway_unconfigured_model',
        message:
          'AI Gateway model deepseek-v4.1-flash has no enabled connection. Add a connection in the AI Gateway app to route this model.',
        model: 'deepseek-v4.1-flash',
      },
    });
    expect(fixture.requests).toHaveLength(0);

    const unconfiguredTraffic = runtime.getSnapshot().traffic;
    expect(unconfiguredTraffic.summary).toEqual({
      total: 3,
      firstAttemptSuccess: 0,
      failoverSuccess: 0,
      failed: 3,
    });
    expect(unconfiguredTraffic.recent).toHaveLength(3);
    for (const entry of unconfiguredTraffic.recent) {
      expect(entry).toMatchObject({ outcome: 'unconfigured', attempts: [], httpStatus: 400 });
      expect(entry).not.toHaveProperty('failureKind');
    }

    await runtime.setConnectionEnabled({ id: connection.id, enabled: true });
    const configured = await postProxy(port, '/v1/chat/completions', {
      headers: { authorization: 'Bearer caller-key' },
      body: JSON.stringify({
        model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash',
        messages: [],
      }),
    });
    expect(configured.status).toBe(200);
    expect(jsonBody(configured.body)).toEqual({ configured: true });
    expect(fixture.requests).toHaveLength(1);
    expect(fixture.requests[0]?.headers.authorization).toBe('Bearer key-primary-unconfigured');

    const configuredTraffic = runtime.getSnapshot().traffic;
    expect(configuredTraffic.summary).toEqual({
      total: 4,
      firstAttemptSuccess: 1,
      failoverSuccess: 0,
      failed: 3,
    });
    expect(configuredTraffic.recent[0]).toMatchObject({
      model: 'deepseek-v4.1-flash',
      outcome: 'success',
      attempts: [{ connectionId: connection.id, label: 'Primary', status: 200 }],
      httpStatus: 200,
    });
  });

  it('rejects opencode-go and other provider-prefixed wire model ids with 400 gateway_provider_mismatch and zero upstream requests', async () => {
    const { runtime, fixture, port } = await setup((_req, res) => {
      res.writeHead(200);
      res.end('{"ok":true}');
    });
    const connection = await runtime.createConnection({
      label: 'Primary',
      apiKey: 'key-primary-mismatch',
    });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [connection.id],
    });

    const expected = {
      error: {
        type: 'gateway_provider_mismatch',
        message: 'AI Gateway routes only chatroom-local-ai-gateway models.',
      },
    };
    for (const model of ['opencode-go/deepseek-v4.1-flash', 'openai/gpt-4o']) {
      const response = await postProxy(port, '/v1/chat/completions', {
        body: JSON.stringify({ model, messages: [] }),
      });
      expect(response.status).toBe(400);
      expect(jsonBody(response.body)).toEqual(expected);
    }
    expect(fixture.requests).toHaveLength(0);
    expect(runtime.getSnapshot().traffic).toEqual({
      summary: EMPTY_TRAFFIC_SUMMARY,
      recent: [],
    });
  });

  it('passes non-connection client errors through without failover, health changes, or pin movement', async () => {
    const { runtime, fixture, port } = await setup((req, res) => {
      if (req.headers.authorization === 'Bearer key-A-client-error') {
        res.writeHead(400, {
          'content-type': 'application/json',
          'x-fixture-error': 'yes',
        });
        res.end('{"error":{"message":"invalid request field"}}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-client-error' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-client-error' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });

    const response = await postProxy(port, '/v1/chat/completions', {
      headers: { 'x-opencode-session': 'session-client-error' },
      body: JSON.stringify({ model: 'deepseek-v4.1-flash', messages: [] }),
    });
    expect(response.status).toBe(400);
    expect(jsonBody(response.body)).toEqual({
      error: { message: 'invalid request field' },
    });
    expect(response.headers['x-fixture-error']).toBe('yes');
    expect(fixture.requests).toHaveLength(1);
    expect(fixture.requests[0]?.headers.authorization).toBe('Bearer key-A-client-error');
    expect(runtime.getSnapshot().failoverEvents).toHaveLength(0);
    expect(runtime.getSnapshot().statuses).toEqual([
      { connectionId: a.id, health: 'ready' },
      { connectionId: b.id, health: 'ready' },
    ]);
    const traffic = runtime.getSnapshot().traffic;
    expect(traffic.summary).toEqual({
      total: 1,
      firstAttemptSuccess: 0,
      failoverSuccess: 0,
      failed: 1,
    });
    expect(traffic.recent[0]).toMatchObject({
      model: 'deepseek-v4.1-flash',
      sessionKey: createHash('sha256').update('session-client-error').digest('hex'),
      outcome: 'client_error',
      attempts: [{ connectionId: a.id, label: 'A', status: 400 }],
      httpStatus: 400,
    });
    expect(traffic.recent[0]).not.toHaveProperty('failureKind');
  });

  it('honors retry-after cooldown hints and skips cooling connections for later requests', async () => {
    const { runtime, fixture, port, events } = await setup((req, res) => {
      if (req.headers.authorization === 'Bearer key-A-cooling') {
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
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-cooling' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-cooling' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });

    const first = await postProxy(port, '/v1/chat/completions', {
      headers: { 'x-opencode-session': 's1' },
      body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
    });
    expect(first.status).toBe(200);
    const statusA = runtime.getSnapshot().statuses.find((entry) => entry.connectionId === a.id);
    expect(statusA?.health).toBe('cooling_down');
    expect(statusA?.cooldownUntil).toBeDefined();
    expect(
      events.some(
        (event) =>
          event.name === 'aiGateway.connectionStatus' && event.data.health === 'cooling_down'
      )
    ).toBe(true);

    const second = await postProxy(port, '/v1/chat/completions', {
      headers: { 'x-opencode-session': 's2' },
      body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
    });
    expect(second.status).toBe(200);
    expect(fixture.requests.map((entry) => entry.headers.authorization)).toEqual([
      'Bearer key-A-cooling',
      'Bearer key-B-cooling',
      'Bearer key-B-cooling',
    ]);
  });

  it('resolves a cooldown from the usage probe when a rate-limit response has no hint', async () => {
    const resetsAt = new Date(Date.now() + 120_000).toISOString();
    const { runtime, fixture, port } = await setup((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/usage') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            usage: {
              rolling: { status: 'rate-limited', resetsAt },
              weekly: { status: 'ok' },
            },
          })
        );
        return;
      }
      if (req.headers.authorization === 'Bearer key-A-usage') {
        res.writeHead(429, { 'content-type': 'application/json' });
        res.end('{"error":{"type":"rate_limit_error"}}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-usage' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-usage' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });

    const first = await postProxy(port, '/v1/chat/completions', {
      headers: { 'x-opencode-session': 'usage-session' },
      body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
    });
    expect(first.status).toBe(200);
    const usageRequest = fixture.requests.find((entry) => entry.url === '/v1/usage');
    expect(usageRequest?.headers.authorization).toBe('Bearer key-A-usage');
    const statusA = runtime.getSnapshot().statuses.find((entry) => entry.connectionId === a.id);
    expect(statusA?.health).toBe('cooling_down');
    expect(statusA?.cooldownUntil).toBeDefined();

    const second = await postProxy(port, '/v1/chat/completions', {
      headers: { 'x-opencode-session': 'usage-session-2' },
      body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
    });
    expect(second.status).toBe(200);
    expect(
      fixture.requests
        .filter((entry) => entry.method === 'POST')
        .map((entry) => entry.headers.authorization)
    ).toEqual(['Bearer key-A-usage', 'Bearer key-B-usage', 'Bearer key-B-usage']);
  });

  it('returns a structured 503 naming the model and attempted connections when all fail', async () => {
    const { runtime, fixture, port, logs } = await setup((req, res) => {
      if (req.headers.authorization === 'Bearer key-A-allfail') {
        res.writeHead(429, {
          'content-type': 'application/json',
          'retry-after': '60',
        });
        res.end('{"error":{"type":"rate_limit_error"}}');
        return;
      }
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end('{"error":{"message":"upstream exploded secret-body"}}');
    });
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-allfail' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-allfail' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });

    const response = await postProxy(port, '/v1/chat/completions', {
      headers: { 'x-opencode-session': 'session-fail' },
      body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
    });
    expect(response.status).toBe(503);
    const body = jsonBody(response.body) as {
      error: {
        type: string;
        message: string;
        model: string;
        attempts: Record<string, unknown>[];
      };
    };
    expect(body.error.type).toBe('gateway_all_connections_failed');
    expect(body.error.model).toBe('deepseek-v4.1-flash');
    expect(body.error.message).toContain('deepseek-v4.1-flash');
    expect(body.error.message).toContain('A: rate_limit (cooling down until ');
    expect(body.error.message).toContain('B: overload');
    expect(body.error.attempts).toEqual([
      {
        connectionId: a.id,
        label: 'A',
        kind: 'rate_limit',
        status: 429,
        cooldownUntil: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
      },
      { connectionId: b.id, label: 'B', kind: 'overload', status: 500 },
    ]);
    const serialized = response.body.toString('utf8');
    expect(serialized).not.toContain('key-A-allfail');
    expect(serialized).not.toContain('key-B-allfail');
    expect(serialized).not.toContain('secret-body');
    expect(fixture.requests).toHaveLength(2);

    const firstTraffic = runtime.getSnapshot().traffic;
    expect(firstTraffic.summary).toEqual({
      total: 1,
      firstAttemptSuccess: 0,
      failoverSuccess: 0,
      failed: 1,
    });
    expect(firstTraffic.recent[0]).toMatchObject({
      model: 'deepseek-v4.1-flash',
      sessionKey: createHash('sha256').update('session-fail').digest('hex'),
      outcome: 'all_failed',
      attempts: [
        { connectionId: a.id, label: 'A', kind: 'rate_limit', status: 429 },
        { connectionId: b.id, label: 'B', kind: 'overload', status: 500 },
      ],
      failureKind: 'overload',
      httpStatus: 503,
    });

    // A second request skips cooling A, retries only B, and reports A's cooldown state.
    const second = await postProxy(port, '/v1/chat/completions', {
      headers: { 'x-opencode-session': 'session-fail-2' },
      body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
    });
    expect(second.status).toBe(503);
    const secondBody = jsonBody(second.body) as {
      error: { message: string; attempts: Record<string, unknown>[] };
    };
    expect(secondBody.error.message).toContain('A: rate_limit (cooling down until');
    expect(secondBody.error.message).toContain('B: overload');
    expect(fixture.requests).toHaveLength(3);
    expect(fixture.requests[2]?.headers.authorization).toBe('Bearer key-B-allfail');

    const secondTraffic = runtime.getSnapshot().traffic;
    expect(secondTraffic.summary).toEqual({
      total: 2,
      firstAttemptSuccess: 0,
      failoverSuccess: 0,
      failed: 2,
    });
    expect(secondTraffic.recent).toHaveLength(2);
    expect(secondTraffic.recent[0]).toMatchObject({
      outcome: 'all_failed',
      attempts: [{ connectionId: b.id, label: 'B', kind: 'overload', status: 500 }],
      failureKind: 'overload',
      httpStatus: 503,
    });
    expect(secondTraffic.recent[1]?.id).toBe(firstTraffic.recent[0]?.id);

    const combinedLogs = logs.join('\n');
    for (const forbidden of ['key-A-allfail', 'key-B-allfail', 'secret-body', 'session-fail']) {
      expect(combinedLogs).not.toContain(forbidden);
    }
  });

  it('returns 503 immediately when every enabled connection is cooling down', async () => {
    const { runtime, fixture, port } = await setup((_req, res) => {
      res.writeHead(429, {
        'content-type': 'application/json',
        'retry-after-ms': '60000',
      });
      res.end('{"error":{"type":"rate_limit_error"}}');
    });
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-cool' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-cool' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });

    const first = await postProxy(port, '/v1/chat/completions', {
      body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
    });
    expect(first.status).toBe(503);
    expect(fixture.requests).toHaveLength(2);

    const second = await postProxy(port, '/v1/chat/completions', {
      body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
    });
    expect(second.status).toBe(503);
    expect(fixture.requests).toHaveLength(2);
    const body = jsonBody(second.body) as {
      error: { message: string; attempts: Record<string, unknown>[] };
    };
    expect(body.error.message).toContain('deepseek-v4.1-flash');
    expect(body.error.message).toContain('A: rate_limit');
    expect(body.error.message).toContain('B: rate_limit');
    expect(body.error.attempts).toHaveLength(2);
    expect(body.error.attempts[0]).toMatchObject({ label: 'A', status: null });
  });

  it('refuses request bodies above 32 MiB with 413', async () => {
    const { runtime, port, fixture } = await setup((_req, res) => {
      res.writeHead(200);
      res.end('ok');
    });
    await runtime.createConnection({ label: 'Primary', apiKey: 'key-size-1111' });
    const result = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('413 response timed out')), 3000);
      const finish = (status: number) => {
        clearTimeout(timer);
        resolve(status);
      };
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port,
          path: '/v1/chat/completions',
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-chatroom-gateway-token': activeToken,
            'content-length': String(32 * 1024 * 1024 + 1),
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => finish(res.statusCode ?? 0));
        }
      );
      req.on('error', () => {
        // The server may close the connection after rejecting the oversized body.
      });
      req.end();
    });
    expect(result).toBe(413);
    expect(fixture.requests).toHaveLength(0);
    expect(runtime.getSnapshot().traffic).toEqual({
      summary: EMPTY_TRAFFIC_SUMMARY,
      recent: [],
    });
  });

  it('aborts the upstream request when the client disconnects', async () => {
    let onClosed: (() => void) | undefined;
    const upstreamClosed = new Promise<void>((resolve) => {
      onClosed = resolve;
    });
    const { runtime, port, logs } = await setup((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: first\n\n');
      res.on('close', () => onClosed?.());
    });
    const connection = await runtime.createConnection({ label: 'A', apiKey: 'key-A-abort' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [connection.id],
    });

    await new Promise<void>((resolve) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port,
          path: '/v1/chat/completions',
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-chatroom-gateway-token': activeToken,
          },
        },
        (res) => {
          res.once('data', () => {
            req.destroy();
            resolve();
          });
        }
      );
      req.on('error', () => {
        // Expected after the intentional client abort.
      });
      req.on('close', () => resolve());
      req.end(JSON.stringify({ model: 'deepseek-v4.1-flash' }));
    });

    await Promise.race([
      upstreamClosed,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('upstream was not aborted')), 3000)
      ),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(runtime.getSnapshot().statuses).toEqual([
      { connectionId: connection.id, health: 'ready' },
    ]);
    const traffic = runtime.getSnapshot().traffic;
    expect(traffic.summary).toEqual({
      total: 1,
      firstAttemptSuccess: 1,
      failoverSuccess: 0,
      failed: 0,
    });
    expect(traffic.recent[0]).toMatchObject({
      outcome: 'success',
      attempts: [{ connectionId: connection.id, label: 'A', status: 200 }],
      httpStatus: 200,
    });
    expect(logs.join('\n')).not.toContain('key-A-abort');
  });

  it('serves concurrent sessions pinned to different connections independently', async () => {
    const { runtime, fixture, port } = await setup((req, res) => {
      const which = req.headers.authorization === 'Bearer key-A-concurrent' ? 'A' : 'B';
      res.writeHead(200, { 'content-type': 'application/json', 'x-fixture-connection': which });
      res.end('{"ok":true}');
    });
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-concurrent' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-concurrent' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });
    const request = (session: string) =>
      postProxy(port, '/v1/chat/completions', {
        headers: { 'x-opencode-session': session },
        body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
      });

    const first = await request('session-1');
    expect(first.headers['x-fixture-connection']).toBe('A');
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [b.id, a.id],
    });
    const second = await request('session-2');
    expect(second.headers['x-fixture-connection']).toBe('B');

    // Restore precedence to [A, B]; both pins stay on their existing connections.
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });
    const [concurrentOne, concurrentTwo] = await Promise.all([
      request('session-1'),
      request('session-2'),
    ]);
    expect(concurrentOne.headers['x-fixture-connection']).toBe('A');
    expect(concurrentTwo.headers['x-fixture-connection']).toBe('B');

    const posts = fixture.requests.filter((entry) => entry.method === 'POST');
    expect(posts).toHaveLength(4);
    const lastTwo = posts
      .slice(-2)
      .map(
        (entry) => `${String(entry.headers['x-opencode-session'])}:${entry.headers.authorization}`
      )
      .sort();
    expect(lastTwo).toEqual([
      'session-1:Bearer key-A-concurrent',
      'session-2:Bearer key-B-concurrent',
    ]);
  });

  it('moves a session pin when the pinned connection cools down', async () => {
    let aCalls = 0;
    const { runtime, fixture, port } = await setup((req, res) => {
      if (req.headers.authorization === 'Bearer key-A-pin-move') {
        aCalls += 1;
        if (aCalls === 2) {
          res.writeHead(429, { 'content-type': 'application/json', 'retry-after-ms': '60000' });
          res.end('{"error":{"type":"rate_limit_error"}}');
          return;
        }
      }
      const which = req.headers.authorization === 'Bearer key-A-pin-move' ? 'A' : 'B';
      res.writeHead(200, { 'content-type': 'application/json', 'x-fixture-connection': which });
      res.end('{"ok":true}');
    });
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-pin-move' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-pin-move' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });
    const request = () =>
      postProxy(port, '/v1/chat/completions', {
        headers: { 'x-opencode-session': 'session-pin-move' },
        body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
      });

    const pinned = await request();
    expect(pinned.headers['x-fixture-connection']).toBe('A');

    const moved = await request();
    expect(moved.headers['x-fixture-connection']).toBe('B');
    const snapshot = runtime.getSnapshot();
    expect(snapshot.failoverEvents[0]).toMatchObject({
      fromConnectionId: a.id,
      toConnectionId: b.id,
      kind: 'rate_limit',
    });
    expect(snapshot.statuses.find((entry) => entry.connectionId === a.id)).toMatchObject({
      health: 'cooling_down',
      lastFailureKind: 'rate_limit',
    });

    // The pin moved to B, so the cooling A connection is not tried again.
    const afterMove = await request();
    expect(afterMove.headers['x-fixture-connection']).toBe('B');
    expect(
      fixture.requests
        .filter((entry) => entry.method === 'POST')
        .map((entry) => entry.headers.authorization)
    ).toEqual([
      'Bearer key-A-pin-move',
      'Bearer key-A-pin-move',
      'Bearer key-B-pin-move',
      'Bearer key-B-pin-move',
    ]);
  });

  it('invalidates session pins after disable, delete, and precedence removal', async () => {
    const { runtime, port } = await setup((req, res) => {
      const auth = req.headers.authorization;
      const which =
        auth === 'Bearer key-A-pin-invalidate'
          ? 'A'
          : auth === 'Bearer key-B-pin-invalidate'
            ? 'B'
            : 'C';
      res.writeHead(200, { 'content-type': 'application/json', 'x-fixture-connection': which });
      res.end('{"ok":true}');
    });
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-pin-invalidate' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-pin-invalidate' });
    const c = await runtime.createConnection({ label: 'C', apiKey: 'key-C-pin-invalidate' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });
    const request = (session: string) =>
      postProxy(port, '/v1/chat/completions', {
        headers: { 'x-opencode-session': session },
        body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
      });

    expect((await request('session-1')).headers['x-fixture-connection']).toBe('A');
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [b.id, a.id],
    });
    // The pin keeps session-1 on A after the precedence reorder.
    expect((await request('session-1')).headers['x-fixture-connection']).toBe('A');

    // Disabling the pinned connection invalidates the pin; re-enabling follows precedence.
    await runtime.setConnectionEnabled({ id: a.id, enabled: false });
    await runtime.setConnectionEnabled({ id: a.id, enabled: true });
    expect((await request('session-1')).headers['x-fixture-connection']).toBe('B');
    expect((await request('session-1')).headers['x-fixture-connection']).toBe('B');

    // Deleting the pinned connection clears its pin and uses the remaining connection.
    await runtime.deleteConnection({ id: b.id });
    expect((await request('session-1')).headers['x-fixture-connection']).toBe('A');

    // Removing a pinned connection from the precedence list invalidates its pin.
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, c.id],
    });
    expect((await request('session-2')).headers['x-fixture-connection']).toBe('A');
    await runtime.setPrecedence({ model: 'deepseek-v4.1-flash', connectionIds: [c.id] });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [c.id, a.id],
    });
    expect((await request('session-2')).headers['x-fixture-connection']).toBe('C');
  });

  it('fails over to the next connection on a network transport failure', async () => {
    const { runtime, fixture, port, events } = await setup((req, res) => {
      if (req.headers.authorization === 'Bearer key-A-network') {
        res.destroy();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', 'x-fixture-connection': 'B' });
      res.end('{"ok":true}');
    });
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-network' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-network' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });

    const response = await postProxy(port, '/v1/chat/completions', {
      headers: { 'x-opencode-session': 'session-network' },
      body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
    });
    expect(response.status).toBe(200);
    expect(response.headers['x-fixture-connection']).toBe('B');
    expect(
      fixture.requests
        .filter((entry) => entry.method === 'POST')
        .map((entry) => entry.headers.authorization)
    ).toEqual(['Bearer key-A-network', 'Bearer key-B-network']);
    const snapshot = runtime.getSnapshot();
    expect(snapshot.failoverEvents[0]).toMatchObject({
      fromConnectionId: a.id,
      toConnectionId: b.id,
      kind: 'network',
    });
    expect(snapshot.statuses.find((entry) => entry.connectionId === a.id)).toMatchObject({
      health: 'error',
      lastFailureKind: 'network',
      lastFailureReason: expect.stringMatching(/^Network error/),
    });
    expect(events.some((event) => event.name === 'aiGateway.failover')).toBe(true);
  });

  it('fails over on 401 auth and 5xx overload responses through the proxy', async () => {
    const { runtime, fixture, port } = await setup((req, res) => {
      const auth = req.headers.authorization;
      if (auth === 'Bearer key-A-status') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end('{"error":{"message":"invalid api key"}}');
        return;
      }
      if (auth === 'Bearer key-B-status') {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end('{"error":{"message":"upstream exploded"}}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', 'x-fixture-connection': 'C' });
      res.end('{"ok":true}');
    });
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-status' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-status' });
    const c = await runtime.createConnection({ label: 'C', apiKey: 'key-C-status' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id, c.id],
    });

    const response = await postProxy(port, '/v1/chat/completions', {
      headers: { 'x-opencode-session': 'session-status' },
      body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
    });
    expect(response.status).toBe(200);
    expect(response.headers['x-fixture-connection']).toBe('C');
    expect(
      fixture.requests
        .filter((entry) => entry.method === 'POST')
        .map((entry) => entry.headers.authorization)
    ).toEqual(['Bearer key-A-status', 'Bearer key-B-status', 'Bearer key-C-status']);
    const snapshot = runtime.getSnapshot();
    expect(snapshot.failoverEvents).toHaveLength(2);
    expect(snapshot.failoverEvents[0]).toMatchObject({
      fromConnectionId: b.id,
      toConnectionId: c.id,
      kind: 'overload',
    });
    expect(snapshot.failoverEvents[1]).toMatchObject({
      fromConnectionId: a.id,
      toConnectionId: b.id,
      kind: 'auth',
    });
    expect(snapshot.statuses.find((entry) => entry.connectionId === a.id)).toMatchObject({
      health: 'error',
      lastFailureKind: 'auth',
    });
    expect(snapshot.statuses.find((entry) => entry.connectionId === b.id)).toMatchObject({
      health: 'error',
      lastFailureKind: 'overload',
    });
    expect(snapshot.statuses.find((entry) => entry.connectionId === c.id)).toEqual({
      connectionId: c.id,
      health: 'ready',
    });
  });

  it('refuses a streamed body above 32 MiB without content-length with 413', async () => {
    const { runtime, port, fixture } = await setup((_req, res) => {
      res.writeHead(200);
      res.end('ok');
    });
    await runtime.createConnection({ label: 'Primary', apiKey: 'key-chunked-1111' });
    const result = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('chunked 413 response timed out')), 15000);
      const finish = (status: number) => {
        clearTimeout(timer);
        resolve(status);
      };
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port,
          path: '/v1/chat/completions',
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-chatroom-gateway-token': activeToken,
            'transfer-encoding': 'chunked',
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => finish(res.statusCode ?? 0));
        }
      );
      req.on('error', () => {
        // The server may close the connection after rejecting the oversized body.
      });
      const chunk = Buffer.alloc(1024 * 1024, 0x61);
      let sent = 0;
      const writeMore = () => {
        while (sent < 33) {
          if (req.destroyed || req.writableEnded) return;
          sent += 1;
          if (!req.write(chunk)) {
            req.once('drain', writeMore);
            return;
          }
        }
        if (!req.writableEnded) req.end();
      };
      writeMore();
    });
    expect(result).toBe(413);
    expect(fixture.requests).toHaveLength(0);
    expect(runtime.getSnapshot().traffic).toEqual({
      summary: EMPTY_TRAFFIC_SUMMARY,
      recent: [],
    });
  });

  it('stops before the next failover attempt when the client aborts during cooldown resolution', async () => {
    let resolveUsageStarted!: () => void;
    const usageStarted = new Promise<void>((resolve) => {
      resolveUsageStarted = resolve;
    });
    const { runtime, fixture, port } = await setup((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/usage') {
        resolveUsageStarted();
        return;
      }
      if (req.headers.authorization === 'Bearer key-A-abort-between') {
        res.writeHead(429, { 'content-type': 'application/json' });
        res.end('{"error":{"type":"rate_limit_error"}}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-abort-between' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-abort-between' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });

    const client = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/v1/chat/completions',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-chatroom-gateway-token': activeToken,
        },
      },
      (res) => {
        res.resume();
      }
    );
    client.on('error', () => {
      // Expected after the intentional client abort.
    });
    client.end(JSON.stringify({ model: 'deepseek-v4.1-flash' }));

    await usageStarted;
    client.destroy();
    await new Promise((resolve) => setTimeout(resolve, 100));

    const posts = fixture.requests.filter((entry) => entry.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]?.headers.authorization).toBe('Bearer key-A-abort-between');
    const snapshot = runtime.getSnapshot();
    expect(snapshot.failoverEvents).toHaveLength(0);
    expect(snapshot.statuses).toEqual([
      { connectionId: a.id, health: 'ready' },
      { connectionId: b.id, health: 'ready' },
    ]);
    expect(snapshot.traffic.summary).toEqual({
      total: 1,
      firstAttemptSuccess: 0,
      failoverSuccess: 0,
      failed: 1,
    });
    const entry = snapshot.traffic.recent[0]!;
    expect(entry).toMatchObject({
      model: 'deepseek-v4.1-flash',
      outcome: 'aborted',
      attempts: [{ connectionId: a.id, label: 'A', kind: 'rate_limit', status: 429 }],
    });
    expect(entry).not.toHaveProperty('httpStatus');
  });

  it('rotates a rate-limited connection to the bottom of the requested model and retries immediately', async () => {
    const { runtime, fixture, port, logs, events } = await setup((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/usage') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"usage":{"rolling":{"status":"ok"},"weekly":{"status":"ok"}}}');
        return;
      }
      if (req.headers.authorization === 'Bearer key-A-rotate-rate') {
        res.writeHead(429, { 'content-type': 'application/json' });
        res.end('{"error":{"type":"rate_limit_error","message":"secret-rate-body"}}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', 'x-fixture-connection': 'B' });
      res.end('{"ok":true}');
    });
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-rotate-rate' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-rotate-rate' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });
    await runtime.setPrecedence({
      model: 'gemini-4-argon',
      connectionIds: [a.id, b.id],
    });

    const rawSession = 'raw-rotation-session-77';
    const response = await postProxy(port, '/v1/chat/completions', {
      headers: { 'x-opencode-session': rawSession },
      body: JSON.stringify({ model: 'chatroom-local-ai-gateway/deepseek-v4.1-flash' }),
    });
    expect(response.status).toBe(200);
    expect(response.headers['x-fixture-connection']).toBe('B');

    const posts = fixture.requests.filter((entry) => entry.method === 'POST');
    expect(posts.map((entry) => entry.headers.authorization)).toEqual([
      'Bearer key-A-rotate-rate',
      'Bearer key-B-rotate-rate',
    ]);

    const snapshot = runtime.getSnapshot();
    expect(snapshot.keyRotations.total).toBe(1);
    const rotation = snapshot.keyRotations.recent[0]!;
    expect(rotation).toMatchObject({
      model: 'deepseek-v4.1-flash',
      sessionKey: createHash('sha256').update(rawSession).digest('hex'),
      connectionId: a.id,
      connectionLabel: 'A',
      failureKind: 'rate_limit',
      retryTargetConnectionId: b.id,
      retryTargetLabel: 'B',
      outcome: 'success',
    });
    expect(rotation.id).toEqual(expect.any(String));
    expect(rotation.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    const pushes = keyRotationPushes(events);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]?.data).toEqual({ total: 1, event: rotation });

    const models = await runtime.listModels();
    expect(
      models.models.find((entry) => entry.baseModel === 'deepseek-v4.1-flash')?.connectionIds
    ).toEqual([b.id, a.id]);
    expect(
      models.models.find((entry) => entry.baseModel === 'gemini-4-argon')?.connectionIds
    ).toEqual([a.id, b.id]);

    expect(snapshot.statuses.find((entry) => entry.connectionId === a.id)?.health).toBe('error');
    const second = await postProxy(port, '/v1/chat/completions', {
      headers: { 'x-opencode-session': 'fresh-session' },
      body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
    });
    expect(second.status).toBe(200);
    const postsAfter = fixture.requests.filter((entry) => entry.method === 'POST');
    expect(postsAfter).toHaveLength(3);
    expect(postsAfter[2]?.headers.authorization).toBe('Bearer key-B-rotate-rate');

    expect(snapshot.traffic.recent[0]).toMatchObject({
      outcome: 'failover_success',
      attempts: [
        { connectionId: a.id, kind: 'rate_limit', status: 429 },
        { connectionId: b.id, status: 200 },
      ],
    });
    expect(snapshot.failoverEvents[0]).toMatchObject({
      fromConnectionId: a.id,
      toConnectionId: b.id,
      kind: 'rate_limit',
    });

    const serialized = JSON.stringify({ snapshot, rotationPushes: pushes });
    const combinedLogs = logs.join('\n');
    for (const secret of [
      'key-A-rotate-rate',
      'key-B-rotate-rate',
      rawSession,
      'secret-rate-body',
    ]) {
      expect(serialized).not.toContain(secret);
      expect(combinedLogs).not.toContain(secret);
    }
    expect(combinedLogs).toContain('key_rotation');
  });

  it('rotates a quota-exhausted connection and records the quota failure kind', async () => {
    const { runtime, fixture, port } = await setup((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/usage') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"usage":{"weekly":{"status":"ok"}}}');
        return;
      }
      if (req.headers.authorization === 'Bearer key-A-quota') {
        res.writeHead(402, { 'content-type': 'application/json' });
        res.end('{"error":{"type":"insufficient_quota"}}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-quota' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-quota' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });

    const response = await postProxy(port, '/v1/chat/completions', {
      body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
    });
    expect(response.status).toBe(200);
    expect(
      fixture.requests
        .filter((entry) => entry.method === 'POST')
        .map((entry) => entry.headers.authorization)
    ).toEqual(['Bearer key-A-quota', 'Bearer key-B-quota']);

    const snapshot = runtime.getSnapshot();
    expect(snapshot.keyRotations.total).toBe(1);
    expect(snapshot.keyRotations.recent[0]).toMatchObject({
      connectionId: a.id,
      failureKind: 'quota',
      retryTargetConnectionId: b.id,
      outcome: 'success',
    });
    const models = await runtime.listModels();
    expect(
      models.models.find((entry) => entry.baseModel === 'deepseek-v4.1-flash')?.connectionIds
    ).toEqual([b.id, a.id]);
    expect(snapshot.traffic.recent[0]?.outcome).toBe('failover_success');
  });

  it('keeps a rotated connection at the bottom after cooldown expiry and honors manual reorder until the next bump', async () => {
    let aCalls = 0;
    const { runtime, fixture, port } = await setup((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/usage') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"usage":{"rolling":{"status":"ok"}}}');
        return;
      }
      if (req.headers.authorization === 'Bearer key-A-manual') {
        aCalls += 1;
        if (aCalls === 1) {
          res.writeHead(429, {
            'content-type': 'application/json',
            'retry-after-ms': '15',
          });
          res.end('{"error":{"type":"rate_limit_error"}}');
          return;
        }
        if (aCalls === 3) {
          res.writeHead(429, { 'content-type': 'application/json' });
          res.end('{"error":{"type":"rate_limit_error"}}');
          return;
        }
      }
      const which = req.headers.authorization === 'Bearer key-A-manual' ? 'A' : 'B';
      res.writeHead(200, { 'content-type': 'application/json', 'x-fixture-connection': which });
      res.end('{"ok":true}');
    });
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-manual' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-manual' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });
    const request = (session: string) =>
      postProxy(port, '/v1/chat/completions', {
        headers: { 'x-opencode-session': session },
        body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
      });

    const first = await request('session-1');
    expect(first.status).toBe(200);
    expect(first.headers['x-fixture-connection']).toBe('B');

    await new Promise((resolve) => setTimeout(resolve, 35));
    const afterCooldown = await request('session-2');
    expect(afterCooldown.headers['x-fixture-connection']).toBe('B');

    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });
    const manual = await request('session-3');
    expect(manual.headers['x-fixture-connection']).toBe('A');
    let models = await runtime.listModels();
    expect(
      models.models.find((entry) => entry.baseModel === 'deepseek-v4.1-flash')?.connectionIds
    ).toEqual([a.id, b.id]);
    expect(runtime.getSnapshot().keyRotations.total).toBe(1);

    const bumpedAgain = await request('session-4');
    expect(bumpedAgain.headers['x-fixture-connection']).toBe('B');
    models = await runtime.listModels();
    expect(
      models.models.find((entry) => entry.baseModel === 'deepseek-v4.1-flash')?.connectionIds
    ).toEqual([b.id, a.id]);
    const rotations = runtime.getSnapshot().keyRotations;
    expect(rotations.total).toBe(2);
    expect(rotations.recent[0]).toMatchObject({
      connectionId: a.id,
      failureKind: 'rate_limit',
      retryTargetConnectionId: b.id,
      outcome: 'success',
    });
    expect(
      fixture.requests
        .filter((entry) => entry.method === 'POST')
        .map((entry) => entry.headers.authorization)
    ).toEqual([
      'Bearer key-A-manual',
      'Bearer key-B-manual',
      'Bearer key-B-manual',
      'Bearer key-A-manual',
      'Bearer key-A-manual',
      'Bearer key-B-manual',
    ]);
  });

  it('keeps a healthy session pin when another connection is bumped', async () => {
    let aCalls = 0;
    let bCalls = 0;
    const { runtime, fixture, port } = await setup((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/usage') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"usage":{"rolling":{"status":"ok"}}}');
        return;
      }
      const auth = req.headers.authorization;
      if (auth === 'Bearer key-A-pin-bump') {
        aCalls += 1;
        if (aCalls <= 2) {
          res.writeHead(429, { 'content-type': 'application/json' });
          res.end('{"error":{"type":"rate_limit_error"}}');
          return;
        }
      }
      if (auth === 'Bearer key-B-pin-bump') {
        bCalls += 1;
        if (bCalls === 1) {
          res.writeHead(429, { 'content-type': 'application/json' });
          res.end('{"error":{"type":"rate_limit_error"}}');
          return;
        }
      }
      const which =
        auth === 'Bearer key-A-pin-bump' ? 'A' : auth === 'Bearer key-B-pin-bump' ? 'B' : 'C';
      res.writeHead(200, { 'content-type': 'application/json', 'x-fixture-connection': which });
      res.end('{"ok":true}');
    });
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-pin-bump' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-pin-bump' });
    const c = await runtime.createConnection({ label: 'C', apiKey: 'key-C-pin-bump' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id, c.id],
    });
    const request = (session: string) =>
      postProxy(port, '/v1/chat/completions', {
        headers: { 'x-opencode-session': session },
        body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
      });

    const first = await request('session-1');
    expect(first.headers['x-fixture-connection']).toBe('C');
    let models = await runtime.listModels();
    expect(
      models.models.find((entry) => entry.baseModel === 'deepseek-v4.1-flash')?.connectionIds
    ).toEqual([c.id, a.id, b.id]);

    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id, c.id],
    });
    const pinned = await request('session-1');
    expect(pinned.headers['x-fixture-connection']).toBe('C');

    const second = await request('session-2');
    expect(second.headers['x-fixture-connection']).toBe('B');
    models = await runtime.listModels();
    expect(
      models.models.find((entry) => entry.baseModel === 'deepseek-v4.1-flash')?.connectionIds
    ).toEqual([b.id, c.id, a.id]);

    const third = await request('session-3');
    expect(third.headers['x-fixture-connection']).toBe('B');
    const pinnedAgain = await request('session-1');
    expect(pinnedAgain.headers['x-fixture-connection']).toBe('C');

    expect(
      fixture.requests
        .filter((entry) => entry.method === 'POST')
        .map((entry) => entry.headers.authorization)
    ).toEqual([
      'Bearer key-A-pin-bump',
      'Bearer key-B-pin-bump',
      'Bearer key-C-pin-bump',
      'Bearer key-C-pin-bump',
      'Bearer key-A-pin-bump',
      'Bearer key-B-pin-bump',
      'Bearer key-B-pin-bump',
      'Bearer key-C-pin-bump',
    ]);
  });

  it('does not retry the next connection after a 2xx response starts streaming', async () => {
    const { runtime, fixture, port } = await setup((req, res) => {
      if (req.headers.authorization === 'Bearer key-A-stream-start') {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
        res.write('data: {"partial":true}\n\n');
        setTimeout(() => res.destroy(), 10);
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-stream-start' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-stream-start' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });

    const result = await new Promise<{ status: number }>((resolve, reject) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port,
          path: '/v1/chat/completions',
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-chatroom-gateway-token': activeToken,
          },
        },
        (res) => {
          res.resume();
          const done = () => resolve({ status: res.statusCode ?? 0 });
          res.once('close', done);
          res.once('error', done);
        }
      );
      req.on('error', reject);
      req.end(JSON.stringify({ model: 'deepseek-v4.1-flash' }));
    });
    expect(result.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(
      fixture.requests
        .filter((entry) => entry.method === 'POST')
        .map((entry) => entry.headers.authorization)
    ).toEqual(['Bearer key-A-stream-start']);
    const snapshot = runtime.getSnapshot();
    expect(snapshot.keyRotations.total).toBe(0);
    expect(snapshot.traffic.recent[0]?.outcome).toBe('success');
  });

  it('records one rotation per failed connection in failure order and returns one 503 without a retry loop', async () => {
    const { runtime, fixture, port, events } = await setup((_req, res) => {
      res.writeHead(429, {
        'content-type': 'application/json',
        'retry-after-ms': '60000',
      });
      res.end('{"error":{"type":"rate_limit_error"}}');
    });
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-allrate' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-allrate' });
    const c = await runtime.createConnection({ label: 'C', apiKey: 'key-C-allrate' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id, c.id],
    });

    const response = await postProxy(port, '/v1/chat/completions', {
      headers: { 'x-opencode-session': 'session-all-rate' },
      body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
    });
    expect(response.status).toBe(503);
    const body = jsonBody(response.body) as {
      error: { attempts: { connectionId: string; kind: string }[] };
    };
    expect(body.error.attempts.map((attempt) => attempt.connectionId)).toEqual([a.id, b.id, c.id]);
    expect(body.error.attempts.map((attempt) => attempt.kind)).toEqual([
      'rate_limit',
      'rate_limit',
      'rate_limit',
    ]);
    const posts = fixture.requests.filter((entry) => entry.method === 'POST');
    expect(posts.map((entry) => entry.headers.authorization)).toEqual([
      'Bearer key-A-allrate',
      'Bearer key-B-allrate',
      'Bearer key-C-allrate',
    ]);

    const snapshot = runtime.getSnapshot();
    expect(snapshot.keyRotations.total).toBe(3);
    expect(snapshot.keyRotations.recent).toMatchObject([
      { connectionId: c.id, failureKind: 'rate_limit', outcome: 'no_next' },
      {
        connectionId: b.id,
        failureKind: 'rate_limit',
        retryTargetConnectionId: c.id,
        outcome: 'failure',
      },
      {
        connectionId: a.id,
        failureKind: 'rate_limit',
        retryTargetConnectionId: b.id,
        outcome: 'failure',
      },
    ]);
    expect(snapshot.keyRotations.recent[0]).not.toHaveProperty('retryTargetConnectionId');
    expect(keyRotationPushes(events).map((push) => push.data)).toMatchObject([
      {
        total: 1,
        event: { connectionId: a.id, outcome: 'failure', retryTargetConnectionId: b.id },
      },
      {
        total: 2,
        event: { connectionId: b.id, outcome: 'failure', retryTargetConnectionId: c.id },
      },
      { total: 3, event: { connectionId: c.id, outcome: 'no_next' } },
    ]);
  });

  it('records a no_next rotation for an already-last connection without emitting configChanged', async () => {
    const { runtime, fixture, port, events } = await setup((_req, res) => {
      res.writeHead(429, {
        'content-type': 'application/json',
        'retry-after-ms': '60000',
      });
      res.end('{"error":{"type":"rate_limit_error"}}');
    });
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-last' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id],
    });
    const configChangesBefore = events.filter(
      (event) => event.name === 'aiGateway.configChanged'
    ).length;

    const response = await postProxy(port, '/v1/chat/completions', {
      headers: { 'x-opencode-session': 'session-last' },
      body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
    });
    expect(response.status).toBe(503);
    expect(fixture.requests.filter((entry) => entry.method === 'POST')).toHaveLength(1);

    const snapshot = runtime.getSnapshot();
    expect(snapshot.keyRotations.total).toBe(1);
    expect(snapshot.keyRotations.recent[0]).toMatchObject({
      model: 'deepseek-v4.1-flash',
      connectionId: a.id,
      connectionLabel: 'A',
      failureKind: 'rate_limit',
      outcome: 'no_next',
    });
    expect(snapshot.keyRotations.recent[0]).not.toHaveProperty('retryTargetConnectionId');
    expect(snapshot.keyRotations.recent[0]).not.toHaveProperty('retryTargetLabel');
    expect(events.filter((event) => event.name === 'aiGateway.configChanged').length).toBe(
      configChangesBefore
    );
    const models = await runtime.listModels();
    expect(
      models.models.find((entry) => entry.baseModel === 'deepseek-v4.1-flash')?.connectionIds
    ).toEqual([a.id]);
    expect(snapshot.failoverEvents).toEqual([]);
  });

  it('does not bump or record rotations for auth, overload, or network failures', async () => {
    const { runtime, fixture, port, events } = await setup((req, res) => {
      const auth = req.headers.authorization;
      if (auth === 'Bearer key-A-nonrotate') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end('{"error":{"message":"invalid api key"}}');
        return;
      }
      if (auth === 'Bearer key-B-nonrotate') {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end('{"error":{"message":"upstream exploded"}}');
        return;
      }
      if (auth === 'Bearer key-C-nonrotate') {
        res.destroy();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', 'x-fixture-connection': 'D' });
      res.end('{"ok":true}');
    });
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-nonrotate' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-nonrotate' });
    const c = await runtime.createConnection({ label: 'C', apiKey: 'key-C-nonrotate' });
    const d = await runtime.createConnection({ label: 'D', apiKey: 'key-D-nonrotate' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id, c.id, d.id],
    });

    const response = await postProxy(port, '/v1/chat/completions', {
      body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
    });
    expect(response.status).toBe(200);
    expect(response.headers['x-fixture-connection']).toBe('D');
    expect(
      fixture.requests
        .filter((entry) => entry.method === 'POST')
        .map((entry) => entry.headers.authorization)
    ).toEqual([
      'Bearer key-A-nonrotate',
      'Bearer key-B-nonrotate',
      'Bearer key-C-nonrotate',
      'Bearer key-D-nonrotate',
    ]);
    const snapshot = runtime.getSnapshot();
    const models = await runtime.listModels();
    expect(
      models.models.find((entry) => entry.baseModel === 'deepseek-v4.1-flash')?.connectionIds
    ).toEqual([a.id, b.id, c.id, d.id]);
    expect(snapshot.keyRotations).toEqual({ total: 0, recent: [] });
    expect(keyRotationPushes(events)).toEqual([]);
    expect(snapshot.failoverEvents.map((event) => event.kind)).toEqual([
      'network',
      'overload',
      'auth',
    ]);
    expect(snapshot.statuses.map((entry) => entry.lastFailureKind)).toEqual([
      'auth',
      'overload',
      'network',
      undefined,
    ]);
  });

  it('resolves a pending rotation as failure when the retry target returns a client error', async () => {
    const { runtime, fixture, port } = await setup((req, res) => {
      if (req.headers.authorization === 'Bearer key-A-target-client') {
        res.writeHead(429, {
          'content-type': 'application/json',
          'retry-after-ms': '60000',
        });
        res.end('{"error":{"type":"rate_limit_error"}}');
        return;
      }
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end('{"error":{"message":"invalid request field"}}');
    });
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-target-client' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-target-client' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });

    const response = await postProxy(port, '/v1/chat/completions', {
      body: JSON.stringify({ model: 'deepseek-v4.1-flash' }),
    });
    expect(response.status).toBe(400);
    expect(jsonBody(response.body)).toEqual({ error: { message: 'invalid request field' } });
    expect(fixture.requests.map((entry) => entry.headers.authorization)).toEqual([
      'Bearer key-A-target-client',
      'Bearer key-B-target-client',
    ]);
    const snapshot = runtime.getSnapshot();
    expect(snapshot.keyRotations.total).toBe(1);
    expect(snapshot.keyRotations.recent[0]).toMatchObject({
      connectionId: a.id,
      failureKind: 'rate_limit',
      retryTargetConnectionId: b.id,
      retryTargetLabel: 'B',
      outcome: 'failure',
    });
    expect(snapshot.traffic.recent[0]).toMatchObject({
      outcome: 'client_error',
      attempts: [{ connectionId: a.id, kind: 'rate_limit' }, { connectionId: b.id }],
    });
    const models = await runtime.listModels();
    expect(
      models.models.find((entry) => entry.baseModel === 'deepseek-v4.1-flash')?.connectionIds
    ).toEqual([b.id, a.id]);
  });

  it('records a pending rotation failure and stops retry when the client aborts during the target attempt', async () => {
    let bStarted!: () => void;
    const bStartedPromise = new Promise<void>((resolve) => {
      bStarted = resolve;
    });
    const { runtime, fixture, port, logs } = await setup((req, res) => {
      if (req.headers.authorization === 'Bearer key-A-abort-pending') {
        res.writeHead(429, {
          'content-type': 'application/json',
          'retry-after-ms': '60000',
        });
        res.end('{"error":{"type":"rate_limit_error"}}');
        return;
      }
      if (req.headers.authorization === 'Bearer key-B-abort-pending') {
        bStarted();
        res.on('close', () => undefined);
        return;
      }
      res.writeHead(200);
      res.end('ok');
    });
    const a = await runtime.createConnection({ label: 'A', apiKey: 'key-A-abort-pending' });
    const b = await runtime.createConnection({ label: 'B', apiKey: 'key-B-abort-pending' });
    await runtime.setPrecedence({
      model: 'deepseek-v4.1-flash',
      connectionIds: [a.id, b.id],
    });

    const client = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/v1/chat/completions',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-chatroom-gateway-token': activeToken,
        },
      },
      (res) => {
        res.resume();
      }
    );
    client.on('error', () => {
      // Expected after the intentional client abort.
    });
    client.end(JSON.stringify({ model: 'deepseek-v4.1-flash' }));

    await bStartedPromise;
    client.destroy();
    await waitForCondition(() => {
      const snapshot = runtime.getSnapshot();
      return snapshot.keyRotations.total === 1 && snapshot.traffic.recent[0]?.outcome === 'aborted';
    });

    expect(
      fixture.requests
        .filter((entry) => entry.method === 'POST')
        .map((entry) => entry.headers.authorization)
    ).toEqual(['Bearer key-A-abort-pending', 'Bearer key-B-abort-pending']);
    const snapshot = runtime.getSnapshot();
    expect(snapshot.keyRotations.recent[0]).toMatchObject({
      connectionId: a.id,
      failureKind: 'rate_limit',
      retryTargetConnectionId: b.id,
      outcome: 'failure',
    });
    expect(snapshot.traffic.recent[0]).toMatchObject({
      outcome: 'aborted',
      attempts: [{ connectionId: a.id, kind: 'rate_limit', status: 429 }, { connectionId: b.id }],
    });
    expect(snapshot.failoverEvents[0]).toMatchObject({
      fromConnectionId: a.id,
      toConnectionId: b.id,
      kind: 'rate_limit',
    });
    const models = await runtime.listModels();
    expect(
      models.models.find((entry) => entry.baseModel === 'deepseek-v4.1-flash')?.connectionIds
    ).toEqual([b.id, a.id]);
    const combinedLogs = logs.join('\n');
    expect(combinedLogs).not.toContain('key-A-abort-pending');
    expect(combinedLogs).not.toContain('key-B-abort-pending');
  });
});

function requestProxy(
  port: number,
  method: string,
  path: string,
  options: { token?: string | null } = {}
): Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }> {
  const token = options.token === undefined ? activeToken : options.token;
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        headers: token ? { 'x-chatroom-gateway-token': token } : {},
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
    req.end();
  });
}

describe('AI Gateway usage route', () => {
  it('returns 401 for GET /usage with a missing or wrong token and makes zero upstream calls', async () => {
    const { fixture, port, token, events } = await setup((_req, res) => {
      res.writeHead(200);
      res.end('{}');
    });

    const missing = await requestProxy(port, 'GET', '/usage', { token: null });
    expect(missing.status).toBe(401);
    expect(jsonBody(missing.body)).toEqual({ error: 'unauthorized' });

    const wrong = await requestProxy(port, 'GET', '/usage', { token: `${token}-wrong` });
    expect(wrong.status).toBe(401);
    expect(jsonBody(wrong.body)).toEqual({ error: 'unauthorized' });

    expect(fixture.requests).toHaveLength(0);
    expect(trafficPushes(events)).toEqual([]);
  });

  it('returns 200 with an empty provider list for GET /usage while disabled and keeps 503 for other paths', async () => {
    const { fixture, port, events } = await setup((_req, res) => {
      res.writeHead(200);
      res.end('{}');
    });

    const usage = await requestProxy(port, 'GET', '/usage');
    expect(usage.status).toBe(200);
    const body = jsonBody(usage.body);
    expect(body.providers).toEqual([]);
    expect(Number.isFinite(Date.parse(body.fetchedAt as string))).toBe(true);

    const unknown = await requestProxy(port, 'GET', '/v1/unknown');
    expect(unknown.status).toBe(503);
    expect(fixture.requests).toHaveLength(0);
    expect(trafficPushes(events)).toEqual([]);
  });

  it('returns the usage report for GET /usage with a connection and records no traffic entry or push', async () => {
    const { runtime, fixture, port, events } = await setup((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/usage') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            usage: {
              rolling: { status: 'ok', percent: 30, resetsAt: '2026-11-21T15:00:00.000Z' },
            },
          })
        );
        return;
      }
      res.writeHead(404);
      res.end('unexpected');
    });
    const connection = await runtime.createConnection({
      label: 'Primary',
      apiKey: 'key-usage-proxy-secret',
    });
    const before = runtime.getSnapshot();
    const eventsBefore = events.length;

    const result = await requestProxy(port, 'GET', '/usage');

    expect(result.status).toBe(200);
    const body = jsonBody(result.body);
    expect(body.providers).toEqual([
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
            meters: [
              { name: 'rolling', status: 'ok', percent: 30, resetsAt: '2026-11-21T15:00:00.000Z' },
            ],
          },
        ],
      },
    ]);
    expect(fixture.requests).toHaveLength(1);
    expect(fixture.requests[0]).toMatchObject({ method: 'GET', url: '/v1/usage' });
    expect(fixture.requests[0]?.headers.authorization).toBe('Bearer key-usage-proxy-secret');
    expect(JSON.stringify(body)).not.toContain('key-usage-proxy-secret');

    const after = runtime.getSnapshot();
    expect(after.traffic).toEqual(before.traffic);
    expect(after.traffic.recent).toEqual([]);
    expect(after.keyChecks).toEqual(before.keyChecks);
    expect(after.keyRotations).toEqual(before.keyRotations);
    expect(after.failoverEvents).toEqual(before.failoverEvents);
    expect(after.statuses).toEqual(before.statuses);
    expect(events.slice(eventsBefore)).toEqual([]);
  });

  it('returns 404 not_found for POST /usage with a valid token', async () => {
    const { runtime, fixture, port } = await setup((_req, res) => {
      res.writeHead(200);
      res.end('{}');
    });
    await runtime.createConnection({ label: 'Primary', apiKey: 'key-usage-post-1111' });

    const result = await postProxy(port, '/usage', { body: '{}' });

    expect(result.status).toBe(404);
    expect(jsonBody(result.body)).toEqual({ error: 'not_found' });
    expect(fixture.requests).toHaveLength(0);
  });

  it('aborts in-flight upstream probes when the client disconnects', async () => {
    let onClosed: (() => void) | undefined;
    const upstreamClosed = new Promise<void>((resolve) => {
      onClosed = resolve;
    });
    const { runtime, fixture, port, events } = await setup((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/usage') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.on('close', () => onClosed?.());
        return;
      }
      res.writeHead(404);
      res.end('unexpected');
    });
    await runtime.createConnection({ label: 'Slow', apiKey: 'key-usage-abort-secret' });
    const before = runtime.getSnapshot();
    const eventsBefore = events.length;

    const req = httpRequest({
      host: '127.0.0.1',
      port,
      path: '/usage',
      method: 'GET',
      headers: { 'x-chatroom-gateway-token': activeToken },
    });
    req.on('error', () => {
      // Expected after the intentional client abort.
    });
    req.end();
    await waitForCondition(() => fixture.requests.length === 1);
    req.destroy();

    await Promise.race([
      upstreamClosed,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('upstream was not aborted')), 3000)
      ),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const after = runtime.getSnapshot();
    expect(after.traffic).toEqual(before.traffic);
    expect(after.keyChecks).toEqual(before.keyChecks);
    expect(after.statuses).toEqual(before.statuses);
    expect(events.slice(eventsBefore)).toEqual([]);
    expect(fixture.requests).toHaveLength(1);
  });
});
