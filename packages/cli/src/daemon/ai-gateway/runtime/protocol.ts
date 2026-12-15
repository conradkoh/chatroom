import { createHash } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

import { decodeModelVariant } from '@workspace/backend/src/domain/entities/harness/model-variant.js';

import { GATEWAY_PROVIDER_ID } from '../types.js';

export type ProtocolDialect =
  'openai-chat' | 'openai-responses' | 'anthropic-messages' | 'google-generative';

export interface ParsedInboundRequest {
  dialect: ProtocolDialect;
  upstreamPath: string;
  model: string;
  sessionKey?: string;
  body: Buffer;
}

export interface ResolvedProxyRoute {
  dialect: ProtocolDialect;
  upstreamPath: string;
  /** Model extracted from a Gemini path, when present. */
  pathModel?: string;
}

const HOP_BY_HOP_HEADERS = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
] as const;

const DROPPED_REQUEST_HEADERS = new Set<string>([
  ...HOP_BY_HOP_HEADERS,
  'host',
  'content-length',
  // Legacy gateway token from older builds; ignored for auth and never forwarded.
  'x-chatroom-gateway-token',
]);

const CREDENTIAL_HEADERS = new Set<string>([
  'authorization',
  'x-api-key',
  'x-goog-api-key',
  'api-key',
]);

const SESSION_HEADER_NAMES = [
  'x-opencode-session',
  'x-opencode-session-id',
  'x-session-affinity',
  'x-session-id',
  'x-client-request-id',
  'session-id',
] as const;

const GOOGLE_ACTIONS = new Set(['generateContent', 'streamGenerateContent']);

const EXACT_ROUTES: Record<string, { dialect: ProtocolDialect; upstreamPath: string }> = {
  '/openai/v1/chat/completions': {
    dialect: 'openai-chat',
    upstreamPath: '/openai/v1/chat/completions',
  },
  '/chat/completions': { dialect: 'openai-chat', upstreamPath: '/openai/v1/chat/completions' },
  '/v1/chat/completions': { dialect: 'openai-chat', upstreamPath: '/openai/v1/chat/completions' },
  '/openai/v1/responses': { dialect: 'openai-responses', upstreamPath: '/openai/v1/responses' },
  '/responses': { dialect: 'openai-responses', upstreamPath: '/openai/v1/responses' },
  '/v1/responses': { dialect: 'openai-responses', upstreamPath: '/openai/v1/responses' },
  '/anthropic/v1/messages': {
    dialect: 'anthropic-messages',
    upstreamPath: '/anthropic/v1/messages',
  },
  '/messages': { dialect: 'anthropic-messages', upstreamPath: '/anthropic/v1/messages' },
  '/v1/messages': { dialect: 'anthropic-messages', upstreamPath: '/anthropic/v1/messages' },
};

function splitUrlPath(urlPath: string): { pathname: string; search: string } {
  const queryIndex = urlPath.indexOf('?');
  if (queryIndex === -1) return { pathname: urlPath, search: '' };
  return { pathname: urlPath.slice(0, queryIndex), search: urlPath.slice(queryIndex) };
}

function isSafeGoogleModelSegment(model: string): boolean {
  // A model is one path segment: reject dot segments, separators, and control
  // characters so the upstream URL cannot escape `/google/v1beta/models/<model>`.
  if (model === '.' || model === '..') return false;
  return !/[/\\\u0000-\u001f\u007f]/.test(model);
}

function stripGatewayModelPrefix(model: string): string {
  const gatewayPrefix = `${GATEWAY_PROVIDER_ID}/`;
  return model.toLowerCase().startsWith(gatewayPrefix) ? model.slice(gatewayPrefix.length) : model;
}

function decodeGoogleModel(rawModel: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawModel);
  } catch {
    return undefined;
  }
  const trimmed = stripGatewayModelPrefix(decoded.trim()).trim();
  return trimmed && isSafeGoogleModelSegment(trimmed) ? trimmed : undefined;
}

function googleRoute(
  pathname: string,
  search: string,
  prefix: string
): ResolvedProxyRoute | undefined {
  if (!pathname.startsWith(prefix)) return undefined;
  const remainder = pathname.slice(prefix.length);
  const colon = remainder.lastIndexOf(':');
  if (colon <= 0) return undefined;
  const rawModel = remainder.slice(0, colon);
  const action = remainder.slice(colon + 1);
  if (!GOOGLE_ACTIONS.has(action)) return undefined;
  const pathModel = decodeGoogleModel(rawModel);
  if (!pathModel) return undefined;
  const encodedModel = encodeURIComponent(pathModel);
  return {
    dialect: 'google-generative',
    upstreamPath: `/google/v1beta/models/${encodedModel}:${action}${search}`,
    pathModel,
  };
}

/** Map an inbound proxy path to its upstream path and dialect. */
export function resolveProxyRoute(urlPath: string): ResolvedProxyRoute | undefined {
  const { pathname, search } = splitUrlPath(urlPath);
  const exact = EXACT_ROUTES[pathname];
  if (exact) {
    return { ...exact, upstreamPath: `${exact.upstreamPath}${search}` };
  }
  const canonicalGoogle = googleRoute(pathname, search, '/google/v1beta/models/');
  if (canonicalGoogle) return canonicalGoogle;
  const bareGoogle = googleRoute(pathname, search, '/models/');
  if (bareGoogle) return bareGoogle;
  return googleRoute(pathname, search, '/v1beta/models/');
}

function invalidRequest(): { ok: false; status: number; error: unknown } {
  return {
    ok: false,
    status: 400,
    error: {
      error: { message: 'AI Gateway: model is missing or invalid', type: 'invalid_request' },
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type NormalizedModel = { ok: true; model: string } | { ok: false; providerMismatch?: boolean };

function normalizeModelId(rawModel: string): NormalizedModel {
  let model = stripGatewayModelPrefix(rawModel.trim());
  if (model.includes('/')) {
    return { ok: false, providerMismatch: true };
  }
  try {
    model = decodeModelVariant(model).model;
  } catch {
    const bracket = model.indexOf('[');
    if (bracket !== -1) model = model.slice(0, bracket);
  }
  const trimmed = model.trim();
  return trimmed.length > 0 ? { ok: true, model: trimmed } : { ok: false };
}

function providerMismatchRequest(): { ok: false; status: number; error: unknown } {
  return {
    ok: false,
    status: 400,
    error: {
      error: {
        type: 'gateway_provider_mismatch',
        message: 'AI Gateway routes only chatroom-local-ai-gateway models.',
      },
    },
  };
}

export function getHeaderValue(headers: IncomingHttpHeaders, name: string): string | undefined {
  const expected = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== expected || value === undefined) continue;
    if (Array.isArray(value)) {
      const first = value.find((entry) => entry.trim().length > 0);
      return first?.trim();
    }
    return String(value).trim();
  }
  return undefined;
}

export function hopByHopHeaderNames(headers: IncomingHttpHeaders): Set<string> {
  const names = new Set<string>(HOP_BY_HOP_HEADERS);
  const connection = getHeaderValue(headers, 'connection');
  if (connection) {
    for (const token of connection.split(',')) {
      const normalized = token.trim().toLowerCase();
      if (normalized) names.add(normalized);
    }
  }
  return names;
}

function extractSessionValue(
  headers: IncomingHttpHeaders,
  bodyJson: Record<string, unknown> | undefined
): string | undefined {
  for (const name of SESSION_HEADER_NAMES) {
    const value = getHeaderValue(headers, name);
    if (value) return value;
  }
  if (!bodyJson) return undefined;
  const direct = bodyJson.session_id;
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  const metadata = bodyJson.metadata;
  if (isRecord(metadata) && typeof metadata.session_id === 'string' && metadata.session_id.trim()) {
    return metadata.session_id.trim();
  }
  const cacheKey = bodyJson.prompt_cache_key;
  if (typeof cacheKey === 'string' && cacheKey.trim()) return cacheKey.trim();
  return undefined;
}

function hashSession(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return createHash('sha256').update(value).digest('hex');
}

// fallow-ignore-next-line complexity
export function parseProxyRequest(input: {
  method: string;
  urlPath: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
}): { ok: true; value: ParsedInboundRequest } | { ok: false; status: number; error: unknown } {
  if (input.method.toUpperCase() !== 'POST') {
    return { ok: false, status: 404, error: { error: 'not_found' } };
  }
  const route = resolveProxyRoute(input.urlPath);
  if (!route) {
    return { ok: false, status: 404, error: { error: 'not_found' } };
  }

  let bodyJson: Record<string, unknown> | undefined;
  let rawModel: string | undefined = route.pathModel;
  if (route.dialect !== 'google-generative') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(input.body.toString('utf8'));
    } catch {
      return invalidRequest();
    }
    if (!isRecord(parsed) || typeof parsed.model !== 'string') {
      return invalidRequest();
    }
    bodyJson = parsed;
    rawModel = parsed.model;
  } else {
    try {
      const parsed = JSON.parse(input.body.toString('utf8'));
      if (isRecord(parsed)) bodyJson = parsed;
    } catch {
      // Gemini paths carry the model; a non-JSON body is forwarded unchanged.
    }
  }

  if (!rawModel) return invalidRequest();
  const normalized = normalizeModelId(rawModel);
  if (!normalized.ok) {
    return normalized.providerMismatch ? providerMismatchRequest() : invalidRequest();
  }

  const sessionKey = hashSession(extractSessionValue(input.headers, bodyJson));
  const value: ParsedInboundRequest = {
    dialect: route.dialect,
    upstreamPath: route.upstreamPath,
    model: normalized.model,
    body: input.body,
    ...(sessionKey ? { sessionKey } : {}),
  };
  return { ok: true, value };
}

export function sanitizeUpstreamRequestHeaders(
  headers: IncomingHttpHeaders,
  apiKey: string
): Record<string, string> {
  const dropped = new Set(DROPPED_REQUEST_HEADERS);
  for (const name of hopByHopHeaderNames(headers)) dropped.add(name);

  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (dropped.has(lower)) continue;
    if (CREDENTIAL_HEADERS.has(lower)) continue;
    result[lower] = Array.isArray(value) ? value.join(', ') : String(value);
  }
  result.authorization = `Bearer ${apiKey}`;
  return result;
}
