// Frame validation stays exhaustive in this single wire module.
// fallow-ignore-file complexity
// The full wire contract is exported for the harness packages that consume this private package.
// fallow-ignore-file unused-export
/**
 * Internal wire contract for the Antigravity Python sidecar.
 *
 * Newline-delimited JSON-RPC 2.0 over stdio. This module frames, validates and
 * shapes frames; it knows nothing about roles, Convex, models or processes.
 */

export const PROTOCOL_VERSION = 1;
export const MAX_FRAME_BYTES = 1024 * 1024;
export const MAX_STDERR_LINES = 8;
export const MAX_STDERR_CHARS = 1024;
export const MAX_TURN_DELTA_CHARS = 16_384;

export const RPC_ERROR = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  invalidState: -32001,
  startupFailed: -32002,
} as const;

export const SIDECAR_STOP_REASONS = [
  'UNSPECIFIED',
  'QUOTA_EXHAUSTED',
  'MAX_MODEL_CALLS_EXCEEDED',
  'MAX_TOOL_CALLS_EXCEEDED',
  'MAX_INPUT_TOKENS_EXCEEDED',
  'MAX_OUTPUT_TOKENS_EXCEEDED',
  'MAX_TOTAL_TOKENS_EXCEEDED',
] as const;
export type StopReason = (typeof SIDECAR_STOP_REASONS)[number];

export const SIDECAR_ERROR_KINDS = [
  'validation',
  'connection',
  'execution',
  'quota',
  'budget',
  'cancelled',
  'timeout',
  'transport',
  'process_exit',
] as const;
export type SidecarErrorKind = (typeof SIDECAR_ERROR_KINDS)[number];

export type ProbeResult =
  { status: 'installed'; version: string } | { status: 'unavailable' | 'error'; reason: string };

export type TurnUsage = Partial<{
  promptTokens: number;
  cachedPromptTokens: number;
  candidateTokens: number;
  thoughtTokens: number;
  totalTokens: number;
  serviceTier: string;
}>;

export type SidecarError = {
  kind: SidecarErrorKind;
  message: string;
  httpStatus?: number;
};

export type TurnEvent =
  | { type: 'text'; turnId: number; delta: string }
  | { type: 'thought'; turnId: number; delta: string }
  | {
      type: 'toolCall';
      turnId: number;
      name: string;
      callId?: string;
      stepId?: string;
      serverName?: string;
    }
  | { type: 'usage'; turnId: number; usage: TurnUsage };

export type TurnTerminal =
  | { status: 'completed'; turnId: number; stopReason: 'UNSPECIFIED' }
  | {
      status: 'failed' | 'aborted' | 'timed_out' | 'process_exited';
      turnId: number;
      error: SidecarError;
      stopReason?: StopReason;
      sessionUsable: boolean;
    };

/** Thrown for any wire violation; every caller turns it into a session fault. */
export class SidecarProtocolError extends Error {}

export type JsonObject = Record<string, unknown>;

export type ResponseFrame = {
  id: number;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
};

export type NotificationFrame = { method: string; params: JsonObject };

export type SidecarNotification =
  { kind: 'event'; event: TurnEvent } | { kind: 'terminal'; terminal: TurnTerminal };

export type LineFramer = { push(chunk: Buffer): void };

export type LineFramerHandlers = {
  onLine(line: string): void;
  onFault(message: string): void;
};

function asObject(value: unknown): JsonObject | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as JsonObject;
}

function requireCount(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new SidecarProtocolError(`Antigravity sidecar sent an invalid ${label}.`);
  }
  return value;
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new SidecarProtocolError(`Antigravity sidecar sent an invalid ${label}.`);
  }
  return value;
}

function optionalString(source: JsonObject, key: string): string | undefined {
  const value = source[key];
  if (value === undefined) return undefined;
  return requireString(value, key);
}

function requireTurnId(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new SidecarProtocolError('Antigravity sidecar sent an invalid turn id.');
  }
  return value;
}

function requireStopReason(value: unknown): StopReason {
  if (typeof value !== 'string' || !(SIDECAR_STOP_REASONS as readonly string[]).includes(value)) {
    throw new SidecarProtocolError('Antigravity sidecar sent an unknown stop reason.');
  }
  return value as StopReason;
}

function requireErrorKind(value: unknown): SidecarErrorKind {
  if (typeof value !== 'string' || !(SIDECAR_ERROR_KINDS as readonly string[]).includes(value)) {
    throw new SidecarProtocolError('Antigravity sidecar sent an unknown error kind.');
  }
  return value as SidecarErrorKind;
}

function readSidecarError(value: unknown): SidecarError {
  const source = asObject(value);
  if (!source) throw new SidecarProtocolError('Antigravity sidecar sent an invalid error.');
  const kind = requireErrorKind(source.kind);
  const message = requireString(source.message, 'error message');
  const httpStatus =
    source.httpStatus === undefined ? undefined : requireCount(source.httpStatus, 'HTTP status');
  return { kind, message, ...(httpStatus === undefined ? {} : { httpStatus }) };
}

function readUsage(value: unknown): TurnUsage {
  const source = asObject(value);
  if (!source) throw new SidecarProtocolError('Antigravity sidecar sent invalid usage.');
  const usage: TurnUsage = {};
  const counts = {
    promptTokens: 'promptTokens',
    cachedPromptTokens: 'cachedPromptTokens',
    candidateTokens: 'candidateTokens',
    thoughtTokens: 'thoughtTokens',
    totalTokens: 'totalTokens',
  } as const;
  for (const key of Object.keys(counts) as (keyof typeof counts)[]) {
    const entry = source[key];
    if (entry !== undefined) usage[key] = requireCount(entry, key);
  }
  if (source.serviceTier !== undefined)
    usage.serviceTier = requireString(source.serviceTier, 'service tier');
  return usage;
}

/** Encodes one request frame; throws when the frame exceeds the line limit. */
export function encodeRequest(id: number, method: string, params: JsonObject): string {
  const frame = JSON.stringify({ jsonrpc: '2.0', id, method, params });
  if (Buffer.byteLength(frame, 'utf8') > MAX_FRAME_BYTES) {
    throw new SidecarProtocolError('The Antigravity request is too large.');
  }
  return `${frame}\n`;
}

/** Parses one decoded line into a response or a notification frame. */
export function parseFrame(line: string): ResponseFrame | NotificationFrame {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    throw new SidecarProtocolError('Antigravity sidecar sent invalid JSON.');
  }
  const frame = asObject(raw);
  if (!frame || frame.jsonrpc !== '2.0') {
    throw new SidecarProtocolError('Antigravity sidecar sent an invalid JSON-RPC frame.');
  }
  if (!('id' in frame) && typeof frame.method === 'string') {
    const params = frame.params === undefined ? {} : asObject(frame.params);
    if (!params)
      throw new SidecarProtocolError('Antigravity sidecar sent invalid notification params.');
    return { method: frame.method, params };
  }
  const id = frame.id;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) {
    throw new SidecarProtocolError('Antigravity sidecar sent an invalid response id.');
  }
  const hasResult = 'result' in frame;
  const hasError = 'error' in frame;
  if (hasResult === hasError) {
    throw new SidecarProtocolError('Antigravity sidecar sent a malformed response.');
  }
  if (hasError) {
    const error = asObject(frame.error);
    if (!error) throw new SidecarProtocolError('Antigravity sidecar sent a malformed error.');
    if (typeof error.code !== 'number' || !Number.isInteger(error.code)) {
      throw new SidecarProtocolError('Antigravity sidecar sent a malformed error code.');
    }
    const message = typeof error.message === 'string' ? error.message : 'The request failed.';
    return { id, error: { code: error.code, message, data: error.data } };
  }
  return { id, result: frame.result };
}

/** Decodes the single JSON object printed by `--probe`; null when unreadable. */
export function parseProbeOutput(stdout: string): ProbeResult | null {
  const line = stdout.split('\n').find((entry) => entry.trim().length > 0);
  if (line === undefined) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  const frame = asObject(raw);
  if (!frame) return null;
  if (
    frame.status === 'installed' &&
    typeof frame.version === 'string' &&
    frame.version.length > 0
  ) {
    return { status: 'installed', version: frame.version };
  }
  if (
    (frame.status === 'unavailable' || frame.status === 'error') &&
    typeof frame.reason === 'string'
  ) {
    return { status: frame.status, reason: frame.reason };
  }
  return null;
}

/** Decodes one child notification; throws on an unknown method or bad payload. */
export function readNotification(frame: NotificationFrame): SidecarNotification {
  const { method, params } = frame;
  if (method === 'turn.text' || method === 'turn.thought') {
    const turnId = requireTurnId(params.turnId);
    const delta = requireString(params.delta, 'delta');
    return {
      kind: 'event',
      event: { type: method === 'turn.text' ? 'text' : 'thought', turnId, delta },
    };
  }
  if (method === 'turn.toolCall') {
    const turnId = requireTurnId(params.turnId);
    const name = requireString(params.name, 'tool name');
    const callId = optionalString(params, 'callId');
    const stepId = optionalString(params, 'stepId');
    const serverName = optionalString(params, 'serverName');
    return {
      kind: 'event',
      event: {
        type: 'toolCall',
        turnId,
        name,
        ...(callId === undefined ? {} : { callId }),
        ...(stepId === undefined ? {} : { stepId }),
        ...(serverName === undefined ? {} : { serverName }),
      },
    };
  }
  if (method === 'turn.usage') {
    return {
      kind: 'event',
      event: {
        type: 'usage',
        turnId: requireTurnId(params.turnId),
        usage: readUsage(params.usage),
      },
    };
  }
  if (method === 'turn.completed') {
    return {
      kind: 'terminal',
      terminal: {
        status: 'completed',
        turnId: requireTurnId(params.turnId),
        stopReason: readCompletedStopReason(frame),
      },
    };
  }
  if (method === 'turn.failed') {
    const status = params.status;
    if (
      status !== 'failed' &&
      status !== 'aborted' &&
      status !== 'timed_out' &&
      status !== 'process_exited'
    ) {
      throw new SidecarProtocolError('Antigravity sidecar sent an unknown turn status.');
    }
    const stopReason =
      params.stopReason === undefined ? undefined : requireStopReason(params.stopReason);
    const sessionUsable = params.sessionUsable;
    if (typeof sessionUsable !== 'boolean') {
      throw new SidecarProtocolError('Antigravity sidecar sent an invalid session usability flag.');
    }
    return {
      kind: 'terminal',
      terminal: {
        status,
        turnId: requireTurnId(params.turnId),
        error: readSidecarError(params.error),
        ...(stopReason === undefined ? {} : { stopReason }),
        sessionUsable,
      },
    };
  }
  throw new SidecarProtocolError('Antigravity sidecar sent an unknown notification.');
}

/**
 * `turn.completed` must carry `UNSPECIFIED`; a completed frame carrying any other
 * stop reason is a protocol violation.
 */
function readCompletedStopReason(frame: NotificationFrame): 'UNSPECIFIED' {
  const stopReason = requireStopReason(frame.params.stopReason);
  if (stopReason !== 'UNSPECIFIED') {
    throw new SidecarProtocolError(
      'Antigravity sidecar completed a turn with a failure stop reason.'
    );
  }
  return 'UNSPECIFIED';
}

export function readProtocolVersion(result: unknown): number {
  const source = asObject(result);
  if (!source)
    throw new SidecarProtocolError('Antigravity sidecar returned an invalid start result.');
  if (typeof source.protocolVersion !== 'number' || !Number.isInteger(source.protocolVersion)) {
    throw new SidecarProtocolError('Antigravity sidecar returned an invalid protocol version.');
  }
  return source.protocolVersion;
}

export function readAcceptedTurnId(result: unknown): number {
  const source = asObject(result);
  if (!source)
    throw new SidecarProtocolError('Antigravity sidecar returned an invalid turn result.');
  return requireTurnId(source.turnId);
}

export function readInterruptRequested(result: unknown): boolean {
  const source = asObject(result);
  if (!source || typeof source.requested !== 'boolean') {
    throw new SidecarProtocolError('Antigravity sidecar returned an invalid interrupt result.');
  }
  return source.requested;
}

/** Bounded, single-line, credential-free diagnostic text. */
export function sanitizeDiagnosticLine(raw: string, secret?: string): string {
  const redacted =
    secret !== undefined && secret.length > 0 ? raw.split(secret).join('[redacted]') : raw;
  const stripped = redacted
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .replace(/[\r\n]+/g, ' ');
  const trimmed = stripped.trim();
  return trimmed.length > MAX_STDERR_CHARS ? trimmed.slice(0, MAX_STDERR_CHARS - 1) + '…' : trimmed;
}

/** Fixed, credential-free message for one rejected request. */
export function describeRpcError(error: { code: number; message: string; data?: unknown }): string {
  if (error.code === RPC_ERROR.invalidState) return 'The Antigravity session is busy.';
  if (error.code === RPC_ERROR.invalidParams)
    return 'The Antigravity session rejected the request.';
  if (error.code === RPC_ERROR.methodNotFound)
    return 'The Antigravity session does not support the request.';
  if (error.code === RPC_ERROR.startupFailed) {
    const data = asObject(error.data);
    const message = data && typeof data.message === 'string' ? data.message : '';
    const detail = sanitizeDiagnosticLine(message);
    return detail.length > 0
      ? `The Antigravity session could not start: ${detail}`
      : 'The Antigravity session could not start.';
  }
  return 'The Antigravity sidecar request failed.';
}

/**
 * Splits an arbitrary byte stream into JSON lines. Partial UTF-8 bytes are held
 * until a line completes and decoded fatally; CRLF is accepted; the pending
 * buffer and each line are bounded by `MAX_FRAME_BYTES`.
 */
export function createLineFramer(handlers: LineFramerHandlers): LineFramer {
  let pending: Buffer = Buffer.alloc(0);
  let faulted = false;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const fault = (message: string): void => {
    if (faulted) return;
    faulted = true;
    handlers.onFault(message);
  };
  return {
    push(chunk: Buffer): void {
      if (faulted) return;
      pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
      for (;;) {
        const index = pending.indexOf(0x0a);
        if (index < 0) break;
        let line = pending.subarray(0, index);
        pending = pending.subarray(index + 1);
        if (line.length > 0 && line[line.length - 1] === 0x0d) {
          line = line.subarray(0, line.length - 1);
        }
        if (line.length > MAX_FRAME_BYTES) {
          fault('Antigravity sidecar sent an over-limit frame.');
          return;
        }
        let text: string;
        try {
          text = decoder.decode(line);
        } catch {
          fault('Antigravity sidecar sent invalid UTF-8.');
          return;
        }
        if (text.trim().length === 0) continue;
        handlers.onLine(text);
      }
      if (pending.length > MAX_FRAME_BYTES) fault('Antigravity sidecar sent an over-limit frame.');
    },
  };
}
