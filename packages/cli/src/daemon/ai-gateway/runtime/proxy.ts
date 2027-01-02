import { createServer } from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';

import { classifyGatewayResponse } from './classify-failure.js';
import { MAX_COOLDOWN_MS, parseCooldownHint } from './cooldown.js';
import type { AIGatewayKeyRotationState } from './key-rotation-state.js';
import {
  getHeaderValue,
  hopByHopHeaderNames,
  parseProxyRequest,
  resolveProxyRoute,
  sanitizeUpstreamRequestHeaders,
} from './protocol.js';
import type { ParsedInboundRequest } from './protocol.js';
import { connectionStatusEquals } from './routing-state.js';
import type { AIGatewayRoutingState, RoutingCandidates } from './routing-state.js';
import type { AIGatewayTrafficState } from './traffic-state.js';
import type { NodeHttpUpstream, UpstreamResponse } from './upstream.js';
import type { StoredConfig, StoredConnection } from '../config/schema.js';
import { GATEWAY_TOKEN_HEADER, tokensEqual } from '../config/token.js';
import type {
  AIGatewayPushEvent,
  ConnectionStatusView,
  FailureKind,
  GatewayAttemptView,
  GatewayUsageReport,
  KeyRotationFailureKind,
  KeyRotationOutcome,
  TrafficAttemptView,
  TrafficEntryView,
  TrafficOutcome,
} from '../types.js';

export interface ProxyDeps {
  token: string;
  upstream: NodeHttpUpstream;
  getConfig: () => StoredConfig;
  getUsage: (input: { signal: AbortSignal }) => Promise<GatewayUsageReport>;
  state: AIGatewayRoutingState;
  traffic: AIGatewayTrafficState;
  keyRotations: AIGatewayKeyRotationState;
  moveConnectionToBottom: (
    model: string,
    connectionId: string
  ) => Promise<{ changed: boolean; inList: boolean }>;
  emit: (event: AIGatewayPushEvent) => void;
  log?: (line: string) => void;
  port?: number;
}

export interface ProxyServerHandle {
  port: number;
  stop(): Promise<void>;
}

const MAX_BODY_BYTES = 32 * 1024 * 1024;
const ERROR_BODY_LIMIT = 64 * 1024;
const USAGE_ROUTE_PATH = '/usage';

interface AttemptRecord extends GatewayAttemptView {
  status: number | null;
}

interface BufferedPrefix {
  chunks: Buffer[];
  ended: boolean;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendUnconfiguredModel(res: ServerResponse, model: string): void {
  sendJson(res, 400, {
    error: {
      type: 'gateway_unconfigured_model',
      message: `AI Gateway model ${model} has no enabled connection. Add a connection in the AI Gateway app to route this model.`,
      model,
    },
  });
}

function abortError(): Error {
  const error = new Error('The operation was aborted');
  error.name = 'AbortError';
  return error;
}

function isAbortLike(error: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true;
  return error instanceof Error && (error.name === 'AbortError' || error.message === 'aborted');
}

function destroyStream(stream: NodeJS.ReadableStream): void {
  const destroyable = stream as NodeJS.ReadableStream & { destroy?: (error?: Error) => void };
  if (typeof destroyable.destroy === 'function') {
    destroyable.destroy();
  }
}

function sanitizeResponseHeaders(headers: IncomingHttpHeaders): Record<string, string | string[]> {
  const hopByHop = hopByHopHeaderNames(headers);
  const result: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (hopByHop.has(lower)) continue;
    result[lower] = value;
  }
  return result;
}

function emitConnectionStatus(
  deps: ProxyDeps,
  connection: StoredConnection,
  now: number,
  before: ConnectionStatusView
): void {
  const after = deps.state.getStatus(connection.id, now);
  if (!connectionStatusEquals(before, after)) {
    deps.emit({ name: 'aiGateway.connectionStatus', data: after });
  }
}

function logLine(deps: ProxyDeps, line: string): void {
  deps.log?.(`[ai-gateway] ${line}`);
}

interface TrafficRecorder {
  parsed: ParsedInboundRequest;
  startedAt: number;
  attempts: TrafficAttemptView[];
  recorded: boolean;
}

function createTrafficRecorder(parsed: ParsedInboundRequest, startedAt: number): TrafficRecorder {
  return { parsed, startedAt, attempts: [], recorded: false };
}

function buildTrafficEntry(
  recorder: TrafficRecorder,
  outcome: TrafficOutcome,
  extra: { failureKind?: FailureKind; httpStatus?: number }
): Omit<TrafficEntryView, 'id'> {
  const entry: Omit<TrafficEntryView, 'id'> = {
    at: new Date().toISOString(),
    model: recorder.parsed.model,
    outcome,
    attempts: recorder.attempts.map((attempt) => ({ ...attempt })),
    latencyMs: Math.max(0, Date.now() - recorder.startedAt),
  };
  if (recorder.parsed.sessionKey) entry.sessionKey = recorder.parsed.sessionKey;
  if (extra.failureKind) entry.failureKind = extra.failureKind;
  if (extra.httpStatus !== undefined) entry.httpStatus = extra.httpStatus;
  return entry;
}

function recordTraffic(
  deps: ProxyDeps,
  recorder: TrafficRecorder,
  outcome: TrafficOutcome,
  extra: { failureKind?: FailureKind; httpStatus?: number } = {}
): void {
  if (recorder.recorded) return;
  recorder.recorded = true;
  const recorded = deps.traffic.record(buildTrafficEntry(recorder, outcome, extra));
  deps.emit({ name: 'aiGateway.traffic', data: recorded });
}

function applyFailedTrafficAttempt(
  attempt: TrafficAttemptView,
  kind: FailureKind,
  status: number | null
): void {
  attempt.kind = kind;
  if (status !== null) attempt.status = status;
}

function normalizedLogPath(upstreamPath: string): string {
  const queryIndex = upstreamPath.indexOf('?');
  return queryIndex === -1 ? upstreamPath : upstreamPath.slice(0, queryIndex);
}

function readRequestBody(
  req: IncomingMessage,
  maxBytes: number
): Promise<{ ok: true; body: Buffer } | { ok: false; tooLarge: true }> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) {
      resolve({ ok: false, tooLarge: true });
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const cleanup = () => {
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('aborted', onAborted);
      req.removeListener('error', onError);
    };
    const finish = (result: { ok: true; body: Buffer } | { ok: false; tooLarge: true }) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const onData = (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buffer.length;
      if (total > maxBytes) {
        cleanup();
        settled = true;
        resolve({ ok: false, tooLarge: true });
        return;
      }
      chunks.push(buffer);
    };
    const onEnd = () => finish({ ok: true, body: Buffer.concat(chunks) });
    const onAborted = () => fail(abortError());
    const onError = (error: Error) => fail(error);
    req.on('data', onData);
    req.once('end', onEnd);
    req.once('aborted', onAborted);
    req.once('error', onError);
  });
}

function readStreamPrefix(stream: NodeJS.ReadableStream, limit: number): Promise<BufferedPrefix> {
  // fallow-ignore-next-line code-duplication
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const cleanup = () => {
      stream.removeListener('data', onData);
      stream.removeListener('end', onEnd);
      stream.removeListener('error', onError);
      stream.removeListener('close', onClose);
    };
    const finish = (ended: boolean) => {
      if (settled) return;
      settled = true;
      cleanup();
      stream.pause();
      resolve({ chunks, ended });
    };
    const onData = (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      chunks.push(buffer);
      total += buffer.length;
      if (total >= limit) finish(false);
    };
    const onEnd = () => finish(true);
    const onError = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const onClose = () => finish(true);
    stream.on('data', onData);
    stream.once('end', onEnd);
    stream.once('error', onError);
    stream.once('close', onClose);
    stream.resume();
  });
}

function pipeUpstreamResponse(
  res: ServerResponse,
  upstream: UpstreamResponse,
  prefix: BufferedPrefix | undefined,
  signal: AbortSignal
): Promise<void> {
  return new Promise((resolve) => {
    if (res.destroyed || signal.aborted) {
      destroyStream(upstream.stream);
      resolve();
      return;
    }
    let settled = false;
    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
      res.removeListener('close', onResponseClose);
      res.removeListener('finish', onFinish);
    };
    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const onAbort = () => {
      destroyStream(upstream.stream);
      if (!res.destroyed) res.destroy();
      finish();
    };
    const onResponseClose = () => {
      if (!res.writableEnded) destroyStream(upstream.stream);
      finish();
    };
    const onFinish = () => finish();
    const onStreamError = () => {
      if (!res.destroyed) res.destroy();
      finish();
    };

    res.writeHead(upstream.status, sanitizeResponseHeaders(upstream.headers));
    signal.addEventListener('abort', onAbort, { once: true });
    res.once('close', onResponseClose);
    res.once('finish', onFinish);

    if (prefix) {
      for (const chunk of prefix.chunks) res.write(chunk);
      if (prefix.ended) {
        res.end();
        finish();
        return;
      }
    }
    upstream.stream.once('error', onStreamError);
    upstream.stream.pipe(res);
  });
}

function describeNetworkFailure(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && code.trim()) return `Network error (${code})`;
  }
  return 'Network error';
}

function buildAllFailedBody(
  model: string,
  attempts: AttemptRecord[]
): {
  error: {
    type: 'gateway_all_connections_failed';
    message: string;
    model: string;
    attempts: AttemptRecord[];
  };
} {
  const described = attempts
    .map((attempt) => {
      const cooling = attempt.cooldownUntil ? ` (cooling down until ${attempt.cooldownUntil})` : '';
      return `${attempt.label}: ${attempt.kind}${cooling}`;
    })
    .join('; ');
  return {
    error: {
      type: 'gateway_all_connections_failed',
      message: `AI Gateway: all connections failed for model ${model}. Attempted: ${described}`,
      model,
      attempts,
    },
  };
}

function emitFailover(
  deps: ProxyDeps,
  model: string,
  sessionKey: string | undefined,
  fromConnection: StoredConnection,
  toConnection: StoredConnection,
  kind: FailureKind
): void {
  const event = deps.state.recordFailover({
    at: new Date().toISOString(),
    model,
    ...(sessionKey ? { sessionKey } : {}),
    fromConnectionId: fromConnection.id,
    fromLabel: fromConnection.label,
    toConnectionId: toConnection.id,
    toLabel: toConnection.label,
    kind,
  });
  deps.emit({ name: 'aiGateway.failover', data: event });
}

interface RotationSubject {
  model: string;
  sessionKey?: string;
  connection: StoredConnection;
  failureKind: KeyRotationFailureKind;
}

interface PendingRotation extends RotationSubject {
  target: StoredConnection;
}

type CompleteFailedAttemptResult =
  { action: 'done' } | { action: 'continue'; pendingRotation?: PendingRotation };

function recordKeyRotation(
  deps: ProxyDeps,
  subject: RotationSubject,
  target: StoredConnection | undefined,
  outcome: KeyRotationOutcome
): void {
  const recorded = deps.keyRotations.record({
    at: new Date().toISOString(),
    model: subject.model,
    ...(subject.sessionKey ? { sessionKey: subject.sessionKey } : {}),
    connectionId: subject.connection.id,
    connectionLabel: subject.connection.label,
    failureKind: subject.failureKind,
    ...(target
      ? {
          retryTargetConnectionId: target.id,
          retryTargetLabel: target.label,
        }
      : {}),
    outcome,
  });
  deps.emit({
    name: 'aiGateway.keyRotation',
    data: { total: recorded.total, event: recorded.event },
  });
  logLine(
    deps,
    `key_rotation model=${subject.model} connection=${subject.connection.id} kind=${subject.failureKind} outcome=${outcome}${target ? ` target=${target.id}` : ''}`
  );
}

async function bumpConnectionToBottom(
  deps: ProxyDeps,
  model: string,
  connection: StoredConnection
): Promise<void> {
  try {
    await deps.moveConnectionToBottom(model, connection.id);
  } catch {
    logLine(deps, `precedence bump failed model=${model} connection=${connection.id}`);
  }
}

function recordFailure(
  deps: ProxyDeps,
  connection: StoredConnection,
  kind: FailureKind,
  reason: string,
  now: number,
  cooldownUntil?: number
): void {
  const before = deps.state.getStatus(connection.id, now);
  deps.state.recordFailure(connection.id, kind, reason, now, cooldownUntil);
  emitConnectionStatus(deps, connection, now, before);
}

function recordSuccessAndPin(
  deps: ProxyDeps,
  connection: StoredConnection,
  parsed: ParsedInboundRequest,
  now: number
): void {
  const before = deps.state.getStatus(connection.id, now);
  deps.state.recordSuccess(connection.id);
  if (parsed.sessionKey) {
    deps.state.setPin(parsed.model, parsed.sessionKey, connection.id);
  }
  emitConnectionStatus(deps, connection, now, before);
}

async function safeUsageCooldown(
  deps: ProxyDeps,
  apiKey: string,
  signal: AbortSignal
): Promise<number | undefined> {
  if (signal.aborted) return undefined;
  try {
    const until = await deps.upstream.fetchUsageCooldown(apiKey, signal);
    if (until === undefined) return undefined;
    const now = Date.now();
    return until > now ? Math.min(until, now + MAX_COOLDOWN_MS) : undefined;
  } catch {
    return undefined;
  }
}

function sendUpstream(
  deps: ProxyDeps,
  headers: Record<string, string>,
  parsed: ParsedInboundRequest,
  signal: AbortSignal
): Promise<UpstreamResponse> {
  return deps.upstream.send({
    method: 'POST',
    url: parsed.upstreamPath,
    headers,
    body: parsed.body,
    signal,
  });
}

interface ConfiguredRequestContext {
  req: IncomingMessage;
  res: ServerResponse;
  deps: ProxyDeps;
  parsed: ParsedInboundRequest;
  signal: AbortSignal;
  candidates: RoutingCandidates;
  startedAt: number;
}

function logAttempt(
  deps: ProxyDeps,
  parsed: ParsedInboundRequest,
  connection: string,
  outcome: string,
  startedAt: number,
  status?: number
): void {
  const statusPart = status !== undefined ? ` status=${status}` : '';
  logLine(
    deps,
    `POST ${normalizedLogPath(parsed.upstreamPath)} model=${parsed.model} connection=${connection} outcome=${outcome}${statusPart} ms=${Date.now() - startedAt}`
  );
}

interface FailedAttemptContext {
  res: ServerResponse;
  deps: ProxyDeps;
  parsed: ParsedInboundRequest;
  connection: StoredConnection;
  nextConnection: StoredConnection | undefined;
  attempts: AttemptRecord[];
  traffic: TrafficRecorder;
  trafficAttempt: TrafficAttemptView;
  kind: FailureKind;
  reason: string;
  status: number | null;
  cooldownUntil?: number;
  startedAt: number;
}

/** Record one connection failure; continue to the next candidate or send the all-failed 503. */
async function completeFailedAttempt(
  ctx: FailedAttemptContext
): Promise<CompleteFailedAttemptResult> {
  const {
    res,
    deps,
    parsed,
    connection,
    nextConnection,
    attempts,
    traffic,
    trafficAttempt,
    kind,
    reason,
    status,
    cooldownUntil,
    startedAt,
  } = ctx;
  const now = Date.now();
  recordFailure(deps, connection, kind, reason, now, cooldownUntil);
  const recordedStatus = deps.state.getStatus(connection.id, now);
  const recordedCooldown =
    recordedStatus.health === 'cooling_down' ? recordedStatus.cooldownUntil : undefined;
  attempts.push({
    connectionId: connection.id,
    label: connection.label,
    kind,
    status,
    ...(recordedCooldown ? { cooldownUntil: recordedCooldown } : {}),
  });
  applyFailedTrafficAttempt(trafficAttempt, kind, status);
  logAttempt(
    deps,
    parsed,
    connection.id,
    kind === 'network' ? 'network_error' : `failure kind=${kind}`,
    startedAt,
    status ?? undefined
  );

  let rotationSubject: RotationSubject | undefined;
  if (kind === 'rate_limit' || kind === 'quota') {
    await bumpConnectionToBottom(deps, parsed.model, connection);
    rotationSubject = {
      model: parsed.model,
      ...(parsed.sessionKey ? { sessionKey: parsed.sessionKey } : {}),
      connection,
      failureKind: kind,
    };
  }

  if (nextConnection) {
    emitFailover(deps, parsed.model, parsed.sessionKey, connection, nextConnection, kind);
    return rotationSubject
      ? { action: 'continue', pendingRotation: { ...rotationSubject, target: nextConnection } }
      : { action: 'continue' };
  }

  if (rotationSubject) {
    recordKeyRotation(deps, rotationSubject, undefined, 'no_next');
  }
  recordTraffic(deps, traffic, 'all_failed', { failureKind: kind, httpStatus: 503 });
  sendJson(res, 503, buildAllFailedBody(parsed.model, attempts));
  return { action: 'done' };
}

// fallow-ignore-next-line complexity
async function handleConfiguredRequest(ctx: ConfiguredRequestContext): Promise<void> {
  const { req, res, deps, parsed, signal, candidates, startedAt } = ctx;
  const traffic = createTrafficRecorder(parsed, startedAt);
  const attempts: AttemptRecord[] = candidates.cooling.map((connection) => {
    const status = deps.state.getStatus(connection.id, Date.now());
    return {
      connectionId: connection.id,
      label: connection.label,
      kind: status.lastFailureKind ?? 'rate_limit',
      status: null,
      ...(status.cooldownUntil ? { cooldownUntil: status.cooldownUntil } : {}),
    };
  });

  const { eligible } = candidates;
  if (eligible.length === 0) {
    for (const attempt of attempts) {
      const skipped: TrafficAttemptView = {
        connectionId: attempt.connectionId,
        label: attempt.label,
        kind: attempt.kind,
      };
      traffic.attempts.push(skipped);
    }
    const failureKind = traffic.attempts.at(-1)?.kind;
    recordTraffic(deps, traffic, 'all_failed', {
      ...(failureKind ? { failureKind } : {}),
      httpStatus: 503,
    });
    logAttempt(deps, parsed, 'none', 'all_failed', startedAt, 503);
    sendJson(res, 503, buildAllFailedBody(parsed.model, attempts));
    return;
  }

  let pendingRotation: PendingRotation | undefined;
  function resolvePendingRotation(outcome: KeyRotationOutcome): void {
    if (!pendingRotation) return;
    recordKeyRotation(deps, pendingRotation, pendingRotation.target, outcome);
    pendingRotation = undefined;
  }

  async function finishNetworkFailure(
    connection: StoredConnection,
    nextConnection: StoredConnection | undefined,
    trafficAttempt: TrafficAttemptView,
    error: unknown,
    status: number | null
  ): Promise<'continue' | 'done'> {
    resolvePendingRotation('failure');
    const result = await completeFailedAttempt({
      res,
      deps,
      parsed,
      connection,
      nextConnection,
      attempts,
      traffic,
      trafficAttempt,
      kind: 'network',
      reason: describeNetworkFailure(error),
      status,
      startedAt,
    });
    if (result.action === 'done') return 'done';
    if (result.pendingRotation) pendingRotation = result.pendingRotation;
    return 'continue';
  }

  for (let index = 0; index < eligible.length; index += 1) {
    const connection = eligible[index];
    if (!connection) continue;
    const nextConnection = eligible[index + 1];
    if (signal.aborted) {
      resolvePendingRotation('failure');
      recordTraffic(deps, traffic, 'aborted');
      return;
    }

    const trafficAttempt: TrafficAttemptView = {
      connectionId: connection.id,
      label: connection.label,
    };
    traffic.attempts.push(trafficAttempt);
    const headers = sanitizeUpstreamRequestHeaders(req.headers, connection.apiKey);
    let upstream: UpstreamResponse;
    try {
      upstream = await sendUpstream(deps, headers, parsed, signal);
    } catch (error) {
      if (isAbortLike(error, signal)) {
        resolvePendingRotation('failure');
        logAttempt(deps, parsed, connection.id, 'aborted', startedAt);
        recordTraffic(deps, traffic, 'aborted');
        return;
      }
      const outcome = await finishNetworkFailure(
        connection,
        nextConnection,
        trafficAttempt,
        error,
        null
      );
      if (outcome === 'done') return;
      continue;
    }

    trafficAttempt.status = upstream.status;
    if (upstream.status >= 200 && upstream.status < 300) {
      resolvePendingRotation('success');
      recordSuccessAndPin(deps, connection, parsed, Date.now());
      logAttempt(deps, parsed, connection.id, 'success', startedAt, upstream.status);
      recordTraffic(deps, traffic, index === 0 ? 'success' : 'failover_success', {
        httpStatus: upstream.status,
      });
      await pipeUpstreamResponse(res, upstream, undefined, signal);
      return;
    }

    let prefix: BufferedPrefix;
    try {
      prefix = await readStreamPrefix(upstream.stream, ERROR_BODY_LIMIT);
    } catch (error) {
      if (isAbortLike(error, signal)) {
        destroyStream(upstream.stream);
        resolvePendingRotation('failure');
        recordTraffic(deps, traffic, 'aborted');
        return;
      }
      const outcome = await finishNetworkFailure(
        connection,
        nextConnection,
        trafficAttempt,
        error,
        upstream.status
      );
      if (outcome === 'done') return;
      continue;
    }

    const joined = Buffer.concat(prefix.chunks);
    const bodyText = joined.subarray(0, ERROR_BODY_LIMIT).toString('utf8');
    const outcome = classifyGatewayResponse(upstream.status, upstream.headers, bodyText);
    if (outcome.kind === 'client_error' || outcome.kind === 'success') {
      resolvePendingRotation('failure');
      logAttempt(deps, parsed, connection.id, 'client_error', startedAt, upstream.status);
      recordTraffic(deps, traffic, 'client_error', { httpStatus: upstream.status });
      await pipeUpstreamResponse(res, upstream, prefix, signal);
      return;
    }

    destroyStream(upstream.stream);
    const failureKind = outcome.failureKind;
    trafficAttempt.kind = failureKind;
    const hint = parseCooldownHint(upstream.headers, bodyText, Date.now());
    let cooldownUntil = hint.until;
    if (cooldownUntil === undefined && (failureKind === 'quota' || failureKind === 'rate_limit')) {
      cooldownUntil = await safeUsageCooldown(deps, connection.apiKey, signal);
    }
    if (signal.aborted) {
      resolvePendingRotation('failure');
      recordTraffic(deps, traffic, 'aborted');
      return;
    }
    resolvePendingRotation('failure');

    const result = await completeFailedAttempt({
      res,
      deps,
      parsed,
      connection,
      nextConnection,
      attempts,
      traffic,
      trafficAttempt,
      kind: failureKind,
      reason: outcome.detail ?? `HTTP ${upstream.status}`,
      status: upstream.status,
      ...(cooldownUntil !== undefined ? { cooldownUntil } : {}),
      startedAt,
    });
    if (result.action === 'done') return;
    if (result.pendingRotation) pendingRotation = result.pendingRotation;
  }
}

function pathnameOf(urlPath: string): string {
  const queryIndex = urlPath.indexOf('?');
  return queryIndex === -1 ? urlPath : urlPath.slice(0, queryIndex);
}

async function handleUsageRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: ProxyDeps,
  signal: AbortSignal
): Promise<void> {
  req.resume();
  if ((req.method ?? '').toUpperCase() !== 'GET') {
    sendJson(res, 404, { error: 'not_found' });
    return;
  }
  const report = await deps.getUsage({ signal });
  if (signal.aborted) return;
  sendJson(res, 200, report);
}

// fallow-ignore-next-line complexity
async function handleProxyRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: ProxyDeps,
  signal: AbortSignal
): Promise<void> {
  if (!tokensEqual(getHeaderValue(req.headers, GATEWAY_TOKEN_HEADER), deps.token)) {
    req.resume();
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }
  if (pathnameOf(req.url ?? '/') === USAGE_ROUTE_PATH) {
    await handleUsageRequest(req, res, deps, signal);
    return;
  }
  if (deps.getConfig().connections.length === 0) {
    req.resume();
    sendJson(res, 503, {
      error: {
        type: 'gateway_disabled',
        message: 'AI Gateway is disabled. Add a connection in the AI Gateway app to enable it.',
      },
    });
    return;
  }
  const startedAt = Date.now();
  if ((req.method ?? '').toUpperCase() !== 'POST') {
    req.resume();
    sendJson(res, 404, { error: 'not_found' });
    return;
  }
  if (!resolveProxyRoute(req.url ?? '/')) {
    req.resume();
    sendJson(res, 404, { error: 'not_found' });
    return;
  }

  let readResult: { ok: true; body: Buffer } | { ok: false; tooLarge: true };
  try {
    readResult = await readRequestBody(req, MAX_BODY_BYTES);
  } catch (error) {
    if (isAbortLike(error, signal)) return;
    sendJson(res, 400, {
      error: { message: 'AI Gateway: request body could not be read', type: 'invalid_request' },
    });
    return;
  }
  if (!readResult.ok) {
    req.resume();
    sendJson(res, 413, {
      error: { message: 'AI Gateway: request body is too large', type: 'invalid_request' },
    });
    return;
  }

  const parsedResult = parseProxyRequest({
    method: req.method ?? '',
    urlPath: req.url ?? '/',
    headers: req.headers,
    body: readResult.body,
  });
  if (!parsedResult.ok) {
    sendJson(res, parsedResult.status, parsedResult.error);
    return;
  }

  const config = deps.getConfig();
  const candidates = deps.state.getCandidates(
    parsedResult.value.model,
    parsedResult.value.sessionKey,
    config,
    startedAt
  );
  if (candidates.eligible.length === 0 && candidates.cooling.length === 0) {
    const traffic = createTrafficRecorder(parsedResult.value, startedAt);
    recordTraffic(deps, traffic, 'unconfigured', { httpStatus: 400 });
    logAttempt(deps, parsedResult.value, 'none', 'unconfigured_model', startedAt, 400);
    sendUnconfiguredModel(res, parsedResult.value.model);
    return;
  }
  await handleConfiguredRequest({
    req,
    res,
    deps,
    parsed: parsedResult.value,
    signal,
    candidates,
    startedAt,
  });
}

// fallow-ignore-next-line complexity
export async function createAIGatewayProxyServer(deps: ProxyDeps): Promise<ProxyServerHandle> {
  const activeControllers = new Set<AbortController>();
  const sockets = new Set<Socket>();
  const server = createServer((req, res) => {
    const controller = new AbortController();
    activeControllers.add(controller);
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
      activeControllers.delete(controller);
    });
    req.on('aborted', () => controller.abort());
    void handleProxyRequest(req, res, deps, controller.signal).catch(() => {
      if (controller.signal.aborted) return;
      logLine(deps, 'proxy request failed: internal_error');
      if (!res.headersSent) {
        sendJson(res, 500, {
          error: { message: 'AI Gateway: internal error', type: 'internal_error' },
        });
      } else if (!res.destroyed) {
        res.destroy();
      }
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  const port = deps.port ?? 0;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('Invalid AI Gateway port');
  }
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('AI Gateway failed to resolve bound port');
  }
  const boundPort = address.port;
  let stopPromise: Promise<void> | undefined;
  return {
    port: boundPort,
    stop() {
      if (stopPromise) return stopPromise;
      stopPromise = new Promise<void>((resolve) => {
        for (const controller of activeControllers) controller.abort();
        activeControllers.clear();
        server.close(() => resolve());
        server.closeAllConnections?.();
        for (const socket of sockets) socket.destroy();
        sockets.clear();
      });
      return stopPromise;
    },
  };
}
