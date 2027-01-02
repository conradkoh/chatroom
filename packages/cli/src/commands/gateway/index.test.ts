import * as fs from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import type { IncomingHttpHeaders, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { gatewayUsage, renderGatewayUsageText } from './index.js';
import { aiGatewayTokenPath } from '../../daemon/ai-gateway/config/paths.js';
import { createAIGateway } from '../../daemon/ai-gateway/runtime/ai-gateway-runtime.js';
import type { AIGatewayRuntime } from '../../daemon/ai-gateway/runtime/ai-gateway-runtime.js';
import type { GatewayUsageReport } from '../../daemon/ai-gateway/types.js';
import { startLocalWebServer } from '../../daemon/local-web/server/create-local-web-server.js';

interface RecordedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
}

type FixtureHandler = (req: RecordedRequest, res: ServerResponse) => void;

interface GatewayHarness {
  webPort: number;
  gatewayPort: number;
  token: string;
  runtime: AIGatewayRuntime;
  requests: RecordedRequest[];
}

const MACHINE_ID = 'machine-gateway-usage';
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
});

async function startUsageFixture(
  handler: FixtureHandler
): Promise<{ url: string; requests: RecordedRequest[] }> {
  const requests: RecordedRequest[] = [];
  const server = createServer((req, res) => {
    const recorded: RecordedRequest = {
      method: req.method ?? '',
      url: req.url ?? '',
      headers: req.headers,
    };
    requests.push(recorded);
    handler(recorded, res);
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

async function setupGateway(handler: FixtureHandler): Promise<GatewayHarness> {
  const fixture = await startUsageFixture(handler);
  const home = await fs.mkdtemp(join(tmpdir(), 'gateway-usage-cli-test-'));
  const runtime = createAIGateway({
    machineId: MACHINE_ID,
    homeDir: home,
    upstreamBaseUrl: fixture.url,
    port: 0,
    log: () => undefined,
    fetchRawModelCatalog: async () => [],
  });
  const web = await startLocalWebServer({ host: '127.0.0.1', port: 0 }, { aiGateway: runtime });
  cleanups.push(async () => {
    await web.stop();
    await runtime.stop();
    await fs.rm(home, { recursive: true, force: true });
  });
  await runtime.start();
  const status = runtime.getStatus();
  if (status.state !== 'ready') throw new Error('gateway did not start');
  const token = (await fs.readFile(aiGatewayTokenPath(MACHINE_ID, home), 'utf8')).trim();
  return {
    webPort: web.port,
    gatewayPort: status.port,
    token,
    runtime,
    requests: fixture.requests,
  };
}

function getGatewayUsage(
  port: number,
  token: string
): Promise<{ status: number; body: GatewayUsageReport }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/usage',
        method: 'GET',
        headers: { 'x-chatroom-gateway-token': token },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as GatewayUsageReport,
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function reserveClosedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('port failed');
  const port = address.port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

function errorOutput(spy: { mock: { calls: unknown[][] } }): string {
  return spy.mock.calls.map((call) => String(call[0])).join('\n');
}

describe('gatewayUsage', () => {
  it('returns the same usage report from the proxy and the CLI against a local fixture upstream', async () => {
    const harness = await setupGateway((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/usage') {
        res.writeHead(200, { 'content-type': 'application/json' });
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
      res.writeHead(404);
      res.end('unexpected');
    });
    const connection = await harness.runtime.createConnection({
      label: 'Primary',
      apiKey: 'sk-e2e-usage-secret-1234',
    });

    const proxyResponse = await getGatewayUsage(harness.gatewayPort, harness.token);
    expect(proxyResponse.status).toBe(200);
    expect(proxyResponse.body.providers).toEqual([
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
              { name: 'weekly', status: 'rate-limited', percent: 100 },
              { name: 'monthly', status: 'ok', percent: 50 },
            ],
          },
        ],
      },
    ]);

    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await gatewayUsage({ port: harness.webPort, format: 'json' });
    expect(log).toHaveBeenCalledTimes(1);
    const cliReport = JSON.parse(String(log.mock.calls[0]?.[0])) as GatewayUsageReport;
    expect(cliReport.providers).toEqual(proxyResponse.body.providers);
    expect(cliReport.fetchedAt).toEqual(expect.any(String));
    expect(JSON.stringify(cliReport)).not.toContain('sk-e2e-usage-secret-1234');
    expect(harness.requests).toHaveLength(2);
    expect(harness.requests.map((entry) => entry.headers.authorization)).toEqual([
      'Bearer sk-e2e-usage-secret-1234',
      'Bearer sk-e2e-usage-secret-1234',
    ]);
  });

  it('prints grouped text with meter lines and a non-ok connection line', async () => {
    const harness = await setupGateway((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/usage') {
        if (req.headers.authorization === 'Bearer sk-text-ok-1111') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              usage: {
                rolling: { status: 'ok', percent: 30, resetsAt: '2026-11-21T15:00:00.000Z' },
                weekly: { status: 'rate-limited', percent: 100 },
              },
            })
          );
          return;
        }
        res.writeHead(429, { 'content-type': 'application/json' });
        res.end('{"error":"slow down"}');
        return;
      }
      res.writeHead(404);
      res.end('unexpected');
    });
    await harness.runtime.createConnection({ label: 'Primary', apiKey: 'sk-text-ok-1111' });
    await harness.runtime.createConnection({ label: 'Limited', apiKey: 'sk-text-limited-2222' });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await gatewayUsage({ port: harness.webPort, format: 'text' });

    const output = String(log.mock.calls[0]?.[0]).split('\n');
    expect(output[0]).toMatch(/^AI Gateway usage \(fetched .+\)$/);
    expect(output).toContain('OpenCode Go (opencode-go)');
    expect(output).toContain('  Primary (enabled)');
    expect(output).toContain('    rolling  30%  ok  resets 2026-11-21T15:00:00.000Z');
    expect(output).toContain('    weekly  100%  rate-limited');
    expect(output).toContain('  Limited (enabled)');
    expect(output).toContain('    unavailable: Rate limited (HTTP 429)');
  });

  it('prints the empty state and the AI Gateway app hint with zero connections', async () => {
    const harness = await setupGateway((_req, res) => {
      res.writeHead(404);
      res.end('unexpected');
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    await gatewayUsage({ port: harness.webPort, format: 'text' });

    expect(String(log.mock.calls[0]?.[0]).split('\n')).toEqual([
      'No AI Gateway connections configured.',
      '💡 Add a connection in the AI Gateway app, then retry.',
    ]);
  });

  it('exits 1 with the unreachable message and daemon hint when the daemon is unreachable', async () => {
    const port = await reserveClosedPort();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

    await gatewayUsage({ port, format: 'text' });

    expect(exit).toHaveBeenCalledWith(1);
    const output = errorOutput(error);
    expect(output).toContain(`Could not reach the Chatroom daemon on port ${port}`);
    expect(output).toContain('chatroom machine daemon start --owner-user-id <userId>');
  });

  it('exits 1 with the rejection message when the daemon rejects the usage request', async () => {
    const server = await startLocalWebServer({ host: '127.0.0.1', port: 0 });
    cleanups.push(() => server.stop());
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

    await gatewayUsage({ port: server.port, format: 'json' });

    expect(exit).toHaveBeenCalledWith(1);
    const output = errorOutput(error);
    expect(output).toContain('AI Gateway usage is unavailable');
    expect(output).toContain('AI Gateway runtime is not available');
  });
});

describe('renderGatewayUsageText', () => {
  function reportWith(providers: GatewayUsageReport['providers']): GatewayUsageReport {
    return { fetchedAt: '2026-01-01T00:00:00.000Z', providers };
  }

  it('returns the empty-state message and hint with zero providers', () => {
    expect(renderGatewayUsageText(reportWith([]))).toEqual([
      'No AI Gateway connections configured.',
      '💡 Add a connection in the AI Gateway app, then retry.',
    ]);
  });

  it('omits missing meter parts and marks disabled connections', () => {
    const lines = renderGatewayUsageText(
      reportWith([
        {
          providerId: 'opencode-go',
          label: 'OpenCode Go',
          connections: [
            {
              connectionId: 'c1',
              label: 'Disabled key',
              enabled: false,
              status: 'ok',
              meters: [{ name: 'rolling' }],
            },
            {
              connectionId: 'c2',
              label: 'Valid key',
              enabled: true,
              status: 'ok',
              meters: [
                {
                  name: 'rolling',
                  percent: 30,
                  status: 'ok',
                  resetsAt: '2026-11-21T15:00:00.000Z',
                },
                { name: 'weekly', percent: 100 },
                { name: 'monthly', status: 'rate-limited' },
              ],
            },
          ],
        },
      ])
    );
    expect(lines).toEqual([
      'AI Gateway usage (fetched 2026-01-01T00:00:00.000Z)',
      '',
      'OpenCode Go (opencode-go)',
      '  Disabled key (disabled)',
      '    rolling',
      '  Valid key (enabled)',
      '    rolling  30%  ok  resets 2026-11-21T15:00:00.000Z',
      '    weekly  100%',
      '    monthly  rate-limited',
    ]);
  });

  it('shows a non-ok status without a reason and strips control characters from labels', () => {
    const lines = renderGatewayUsageText(
      reportWith([
        {
          providerId: 'opencode-go',
          label: 'Open\u001b[31mCode Go',
          connections: [
            {
              connectionId: 'c1',
              label: 'Bad\u0007\nLabel',
              enabled: true,
              status: 'unavailable',
              meters: [],
            },
            {
              connectionId: 'c2',
              label: 'Invalid',
              enabled: true,
              status: 'invalid_key',
              meters: [],
              reason: 'Invalid API key (HTTP 401)',
            },
          ],
        },
      ])
    );
    expect(lines).toContain('OpenCode Go (opencode-go)');
    expect(lines).toContain('  Bad Label (enabled)');
    expect(lines).toContain('    unavailable');
    expect(lines).toContain('    invalid_key: Invalid API key (HTTP 401)');
  });
});
