import * as http from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import * as https from 'node:https';

import { parseUsageCooldown } from './cooldown.js';

export interface UpstreamResponse {
  status: number;
  headers: IncomingHttpHeaders;
  stream: NodeJS.ReadableStream;
}

export interface UpstreamRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: Buffer;
  signal: AbortSignal;
}

const USAGE_TIMEOUT_MS = 1500;
const USAGE_MAX_BODY_BYTES = 64 * 1024;

function abortError(): Error {
  const error = new Error('The operation was aborted');
  error.name = 'AbortError';
  return error;
}

function buildTargetUrl(baseUrl: string, path: string): URL {
  const base = baseUrl.replace(/\/+$/, '');
  const target = new URL(`${base}${path.startsWith('/') ? path : `/${path}`}`);
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new Error(`Unsupported upstream protocol: ${target.protocol}`);
  }
  return target;
}

function readStreamBody(stream: NodeJS.ReadableStream, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    const cleanup = () => {
      stream.removeListener('data', onData);
      stream.removeListener('end', onEnd);
      stream.removeListener('error', onError);
    };
    const onData = (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buffer.length;
      if (total > maxBytes) {
        cleanup();
        reject(new Error('usage response too large'));
        return;
      }
      chunks.push(buffer);
    };
    const onEnd = () => {
      cleanup();
      resolve(Buffer.concat(chunks));
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    stream.on('data', onData);
    stream.once('end', onEnd);
    stream.once('error', onError);
  });
}

/** Real upstream adapter: forwards raw request bytes and streams raw response bytes. */
export class NodeHttpUpstream {
  constructor(private readonly baseUrl: string) {}

  send(request: UpstreamRequest): Promise<UpstreamResponse> {
    const target = buildTargetUrl(this.baseUrl, request.url);
    const transport = target.protocol === 'https:' ? https : http;
    const headers: Record<string, string> = {
      ...request.headers,
      'content-length': String(request.body.length),
    };

    return new Promise((resolve, reject) => {
      if (request.signal.aborted) {
        reject(abortError());
        return;
      }
      let settled = false;
      let responseAbortListener: (() => void) | undefined;
      const req = transport.request(target, { method: request.method, headers }, (res) => {
        if (settled) {
          res.resume();
          return;
        }
        settled = true;
        responseAbortListener = () => {
          res.destroy(abortError());
        };
        request.signal.addEventListener('abort', responseAbortListener, { once: true });
        res.once('close', () => {
          if (responseAbortListener) {
            request.signal.removeEventListener('abort', responseAbortListener);
          }
        });
        resolve({ status: res.statusCode ?? 0, headers: res.headers, stream: res });
      });

      const onAbort = () => {
        req.destroy(abortError());
      };
      request.signal.addEventListener('abort', onAbort, { once: true });
      req.once('error', (error) => {
        request.signal.removeEventListener('abort', onAbort);
        if (!settled) {
          settled = true;
          reject(request.signal.aborted ? abortError() : error);
        }
      });
      req.once('close', () => {
        request.signal.removeEventListener('abort', onAbort);
        if (!settled && request.signal.aborted) {
          settled = true;
          reject(abortError());
        }
      });
      req.end(request.body);
    });
  }

  async fetchUsageCooldown(apiKey: string, signal: AbortSignal): Promise<number | undefined> {
    if (signal.aborted) return undefined;
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    const timeout = setTimeout(() => controller.abort(), USAGE_TIMEOUT_MS);
    try {
      const response = await this.send({
        method: 'GET',
        url: '/v1/usage',
        headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
        body: Buffer.alloc(0),
        signal: controller.signal,
      });
      if (response.status < 200 || response.status >= 300) {
        destroyStream(response.stream);
        return undefined;
      }
      const raw = await readStreamBody(response.stream, USAGE_MAX_BODY_BYTES);
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw.toString('utf8'));
      } catch {
        return undefined;
      }
      return parseUsageCooldown(parsed, Date.now());
    } catch {
      return undefined;
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', onAbort);
    }
  }
}

function destroyStream(stream: NodeJS.ReadableStream): void {
  const destroyable = stream as NodeJS.ReadableStream & { destroy?: (error?: Error) => void };
  if (typeof destroyable.destroy === 'function') {
    destroyable.destroy();
  }
}
