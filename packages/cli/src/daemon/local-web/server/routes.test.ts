import type { IncomingMessage, ServerResponse } from 'node:http';

import { describe, expect, it, vi } from 'vitest';

import { handleHealth, handleHarnessHistory, routeRequest } from './routes.js';
import type { StreamHub } from './stream-hub.js';
import type { PersistenceStore } from '../../infrastructure/persistence/index.js';

const TOKEN = 'routes-test-token';

function mockResponse(): ServerResponse & {
  statusCode?: number | undefined;
  body?: string | undefined;
} {
  const res = {
    statusCode: undefined as number | undefined,
    body: undefined as string | undefined,
    writeHead(status: number, _headers?: Record<string, string>) {
      this.statusCode = status;
    },
    end(chunk?: string) {
      this.body = chunk;
    },
    write: vi.fn(),
  };
  return res as unknown as ServerResponse & {
    statusCode?: number | undefined;
    body?: string | undefined;
  };
}

function mockRequest(url: string, authorization?: string): IncomingMessage {
  return {
    method: 'GET',
    url,
    headers: authorization ? { authorization } : {},
  } as IncomingMessage;
}

function streamHub(): StreamHub {
  return { publish: vi.fn(), subscribe: vi.fn() } as unknown as StreamHub;
}

describe('handleHealth', () => {
  it('returns ok status', () => {
    const res = mockResponse();
    handleHealth({} as IncomingMessage, res);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toEqual({ status: 'ok', service: 'v2-local-web' });
  });
});

describe('handleHarnessHistory', () => {
  it('returns empty lines when persistence is missing', () => {
    const res = mockResponse();
    const req = { url: '/api/harness/history' } as IncomingMessage;
    handleHarnessHistory(req, res, undefined);
    expect(JSON.parse(res.body!)).toEqual({ lines: [] });
  });

  it('reads lines from persistence with query params', () => {
    const line = {
      type: 'harness.stream' as const,
      harness: 'h1',
      stream: 'stdout' as const,
      line: 'hello',
      timestamp: 1,
    };
    const persistence = {
      listHarnessStreamLines: vi.fn().mockReturnValue([line]),
    } as unknown as PersistenceStore;

    const res = mockResponse();
    const req = { url: '/api/harness/history?harness=h1&limit=10' } as IncomingMessage;
    handleHarnessHistory(req, res, persistence);

    expect(persistence.listHarnessStreamLines).toHaveBeenCalledWith({
      harness: 'h1',
      limit: 10,
    });
    expect(JSON.parse(res.body!)).toEqual({ lines: [line] });
  });
});

describe('routeRequest', () => {
  it('serves /health without a token', () => {
    const res = mockResponse();
    routeRequest(mockRequest('/health'), res, { streamHub: streamHub(), token: TOKEN });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toEqual({ status: 'ok', service: 'v2-local-web' });
  });

  it('refuses /api/* without the token', () => {
    const res = mockResponse();
    routeRequest(mockRequest('/api/harness/history'), res, {
      streamHub: streamHub(),
      token: TOKEN,
    });
    expect(res.statusCode).toBe(401);
    expect(JSON.parse(res.body!)).toEqual({ error: 'unauthorized' });
  });

  it('refuses /api/* with a wrong bearer token', () => {
    const res = mockResponse();
    routeRequest(mockRequest('/api/harness/history', 'Bearer nope'), res, {
      streamHub: streamHub(),
      token: TOKEN,
    });
    expect(res.statusCode).toBe(401);
  });

  it('serves /api/* with the bearer token', () => {
    const res = mockResponse();
    routeRequest(mockRequest('/api/harness/history', `Bearer ${TOKEN}`), res, {
      streamHub: streamHub(),
      token: TOKEN,
    });
    expect(res.statusCode).toBe(200);
  });

  it('refuses /events/* without the token and never subscribes', () => {
    const hub = streamHub();
    const res = mockResponse();
    routeRequest(mockRequest('/events/harness-stream'), res, { streamHub: hub, token: TOKEN });
    expect(res.statusCode).toBe(401);
    expect(hub.subscribe).not.toHaveBeenCalled();
  });

  it('returns 404 for an unknown path even with the token', () => {
    const res = mockResponse();
    routeRequest(mockRequest('/nope', `Bearer ${TOKEN}`), res, {
      streamHub: streamHub(),
      token: TOKEN,
    });
    expect(res.statusCode).toBe(404);
    expect(JSON.parse(res.body!)).toEqual({ error: 'not_found' });
  });
});
