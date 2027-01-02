import type { IncomingMessage, ServerResponse } from 'node:http';

import { describe, expect, it, vi } from 'vitest';

import { handleHealth, handleHarnessHistory, routeRequest } from './routes.js';
import type { StreamHub } from './stream-hub.js';
import { getVersion } from '../../../version.js';
import type { PersistenceStore } from '../../infrastructure/repository/persistence/index.js';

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

function mockRequest(url: string, headers: Record<string, string> = {}): IncomingMessage {
  return {
    method: 'GET',
    url,
    headers,
    on: vi.fn(),
  } as unknown as IncomingMessage;
}

function streamHub(): StreamHub {
  const unsubscribe = vi.fn();
  return {
    publish: vi.fn(),
    subscribe: vi.fn(() => unsubscribe),
  } as unknown as StreamHub;
}

describe('handleHealth', () => {
  it('returns ok status', () => {
    const res = mockResponse();
    handleHealth({} as IncomingMessage, res);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toEqual({
      status: 'ok',
      service: 'v2-local-web',
      version: getVersion(),
      pid: process.pid,
    });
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
    routeRequest(mockRequest('/health'), res, { streamHub: streamHub() });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toEqual({
      status: 'ok',
      service: 'v2-local-web',
      version: getVersion(),
      pid: process.pid,
    });
  });

  it('serves /api/* without a token header or query', () => {
    const res = mockResponse();
    routeRequest(mockRequest('/api/harness/history'), res, { streamHub: streamHub() });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toEqual({ lines: [] });
  });

  it('serves /api/* even when a stale token header or query is present', () => {
    const withHeader = mockResponse();
    routeRequest(
      mockRequest('/api/harness/history', { authorization: 'Bearer stale-token' }),
      withHeader,
      { streamHub: streamHub() }
    );
    expect(withHeader.statusCode).toBe(200);

    const withQuery = mockResponse();
    routeRequest(mockRequest('/api/harness/history?token=stale-token'), withQuery, {
      streamHub: streamHub(),
    });
    expect(withQuery.statusCode).toBe(200);
  });

  it('serves /events/* without a token and subscribes', () => {
    const hub = streamHub();
    const res = mockResponse();
    routeRequest(mockRequest('/events/harness-stream'), res, { streamHub: hub });
    expect(res.statusCode).toBe(200);
    expect(hub.subscribe).toHaveBeenCalledOnce();
  });

  it('returns 404 for an unknown path', () => {
    const res = mockResponse();
    routeRequest(mockRequest('/nope'), res, { streamHub: streamHub() });
    expect(res.statusCode).toBe(404);
    expect(JSON.parse(res.body!)).toEqual({ error: 'not_found' });
  });
});
