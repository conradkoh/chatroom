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

export type UpstreamUsageProbe =
  | { kind: 'response'; status: number; headers: IncomingHttpHeaders; bodyText: string }
  | { kind: 'timeout' }
  | { kind: 'network_error'; code?: string }
  | { kind: 'aborted' };

const USAGE_TIMEOUT_MS = 1500;
const USAGE_MAX_BODY_BYTES = 64 * 1024;
export const DEFAULT_KEY_CHECK_TIMEOUT_MS = 5000;
const KEY_CHECK_MAX_BODY_BYTES = 64 * 1024;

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

// fallow-ignore-next-line complexity
function safeNetworkErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  if (typeof code !== 'string') return undefined;
  const trimmed = code.trim();
  if (!trimmed || trimmed.length > 40 || !/^[A-Za-z0-9_-]+$/.test(trimmed)) return undefined;
  return trimmed;
}

function networkErrorProbe(error: unknown): UpstreamUsageProbe {
  const code = safeNetworkErrorCode(error);
  return code ? { kind: 'network_error', code } : { kind: 'network_error' };
}

function readStreamTextCapped(stream: NodeJS.ReadableStream, maxBytes: number): Promise<string> {
  // fallow-ignore-next-line code-duplication
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const cleanup = () => {
      stream.removeListener('data', onData);
      stream.removeListener('end', onEnd);
      stream.removeListener('error', onError);
    };
    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks).subarray(0, maxBytes).toString('utf8'));
    };
    const onData = (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (total + buffer.length > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) chunks.push(buffer.subarray(0, remaining));
        total = maxBytes;
        destroyStream(stream);
        finish();
        return;
      }
      chunks.push(buffer);
      total += buffer.length;
    };
    const onEnd = () => finish();
    const onError = (error: Error) => {
      if (settled) return;
      settled = true;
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

  // fallow-ignore-next-line complexity
  async probeUsage(
    apiKey: string,
    input: { signal: AbortSignal; timeoutMs?: number }
  ): Promise<UpstreamUsageProbe> {
    const { signal } = input;
    const timeoutMs = input.timeoutMs ?? DEFAULT_KEY_CHECK_TIMEOUT_MS;
    if (signal.aborted) return { kind: 'aborted' };
    const controller = new AbortController();
    let timedOut = false;
    const onAbort = () => controller.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      const response = await this.send({
        method: 'GET',
        url: '/v1/usage',
        headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
        body: Buffer.alloc(0),
        signal: controller.signal,
      });
      let bodyText: string;
      try {
        bodyText = await readStreamTextCapped(response.stream, KEY_CHECK_MAX_BODY_BYTES);
      } catch (error) {
        if (signal.aborted) return { kind: 'aborted' };
        if (timedOut) return { kind: 'timeout' };
        return networkErrorProbe(error);
      }
      if (signal.aborted) return { kind: 'aborted' };
      if (timedOut) return { kind: 'timeout' };
      return { kind: 'response', status: response.status, headers: response.headers, bodyText };
    } catch (error) {
      if (signal.aborted) return { kind: 'aborted' };
      if (timedOut) return { kind: 'timeout' };
      return networkErrorProbe(error);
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
