import { createServer } from 'node:http';
import type { IncomingHttpHeaders, ServerResponse } from 'node:http';

import { afterEach, describe, expect, it } from 'vitest';

import { DEFAULT_KEY_CHECK_TIMEOUT_MS, NodeHttpUpstream } from './upstream.js';

interface RecordedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
});

async function startFixture(
  handler: (req: RecordedRequest, res: ServerResponse) => void | Promise<void>
): Promise<{ url: string; requests: RecordedRequest[] }> {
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
    await handler(recorded, res);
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
  return { url: `http://127.0.0.1:${address.port}`, requests };
}

describe('NodeHttpUpstream.probeUsage', () => {
  it('uses the default 5000 ms timeout', () => {
    expect(DEFAULT_KEY_CHECK_TIMEOUT_MS).toBe(5000);
  });

  it('probes GET /v1/usage with the saved key bearer and structured response body', async () => {
    const fixture = await startFixture((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'x-fixture': 'yes' });
      res.end('{"usage":{"rolling":{"status":"ok"}}}');
    });
    const upstream = new NodeHttpUpstream(fixture.url);
    const controller = new AbortController();
    const probe = await upstream.probeUsage('key-upstream-1234', {
      signal: controller.signal,
      timeoutMs: 1000,
    });
    expect(probe).toEqual({
      kind: 'response',
      status: 200,
      headers: expect.objectContaining({ 'x-fixture': 'yes' }),
      bodyText: '{"usage":{"rolling":{"status":"ok"}}}',
    });
    expect(fixture.requests).toHaveLength(1);
    expect(fixture.requests[0]).toMatchObject({
      method: 'GET',
      url: '/v1/usage',
      body: '',
    });
    expect(fixture.requests[0]?.headers.authorization).toBe('Bearer key-upstream-1234');
    expect(fixture.requests[0]?.headers.accept).toBe('application/json');
  });

  it('returns non-2xx responses as structured probes with bodies capped at 64 KiB', async () => {
    const unauthorizedFixture = await startFixture((_req, res) => {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end('{"error":"invalid key"}');
    });
    const unauthorized = await new NodeHttpUpstream(unauthorizedFixture.url).probeUsage(
      'key-wrong',
      {
        signal: new AbortController().signal,
        timeoutMs: 1000,
      }
    );
    expect(unauthorized).toMatchObject({
      kind: 'response',
      status: 401,
      bodyText: '{"error":"invalid key"}',
    });

    const bigFixture = await startFixture((_req, res) => {
      res.writeHead(200);
      res.end('x'.repeat(70 * 1024));
    });
    const big = await new NodeHttpUpstream(bigFixture.url).probeUsage('key-big', {
      signal: new AbortController().signal,
      timeoutMs: 1000,
    });
    expect(big.kind).toBe('response');
    if (big.kind === 'response') {
      expect(big.status).toBe(200);
      expect(Buffer.byteLength(big.bodyText)).toBeLessThanOrEqual(64 * 1024);
      expect(big.bodyText.length).toBeGreaterThan(0);
    }
  });

  it('returns timeout when the usage probe exceeds timeoutMs', async () => {
    const fixture = await startFixture((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      // Intentionally never end the response.
      res.on('close', () => undefined);
    });
    const upstream = new NodeHttpUpstream(fixture.url);
    const probe = await upstream.probeUsage('key-timeout', {
      signal: new AbortController().signal,
      timeoutMs: 30,
    });
    expect(probe).toEqual({ kind: 'timeout' });
  });

  it('returns aborted when the caller signal is already or later aborted', async () => {
    const upstream = new NodeHttpUpstream('http://127.0.0.1:1');
    const preAborted = new AbortController();
    preAborted.abort();
    const immediate = await upstream.probeUsage('key-aborted', {
      signal: preAborted.signal,
      timeoutMs: 1000,
    });
    expect(immediate).toEqual({ kind: 'aborted' });

    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const fixture = await startFixture((_req, res) => {
      started();
      res.on('close', () => undefined);
    });
    const controller = new AbortController();
    const pending = new NodeHttpUpstream(fixture.url).probeUsage('key-abort-later', {
      signal: controller.signal,
      timeoutMs: 5000,
    });
    await startedPromise;
    controller.abort();
    await expect(pending).resolves.toEqual({ kind: 'aborted' });
  });

  it('returns network_error for a connection failure with a safe error code', async () => {
    const fixture = await startFixture((_req, res) => {
      res.destroy();
    });
    const probe = await new NodeHttpUpstream(fixture.url).probeUsage('key-network', {
      signal: new AbortController().signal,
      timeoutMs: 1000,
    });
    expect(probe.kind).toBe('network_error');
    if (probe.kind === 'network_error' && probe.code !== undefined) {
      expect(probe.code).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(JSON.stringify(probe)).not.toContain('key-network');
    }
  });
});
