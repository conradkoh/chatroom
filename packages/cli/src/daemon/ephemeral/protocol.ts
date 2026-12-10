/**
 * Fleet wire protocol.
 *
 * Both legs use the same framing: one JSON object per line, version 1. A
 * request names one operation and an opaque argument object. A response is
 * either a result or a named cause with a human message.
 *
 * The host CLI speaks this protocol over the `AF_UNIX` socket. The daemon
 * speaks the same shape to the in-container probe over Docker exec, but the
 * probe writes a single unsolicited line and takes no request.
 */

import { z } from 'zod';

const PROTOCOL_VERSION = 1;
/** One request or response line must not exceed this size. */
export const MAX_LINE_BYTES = 1024 * 1024;

export type FleetOp = 'status' | 'create' | 'list' | 'ping' | 'delete' | 'shutdown';

/**
 * Every failure the fleet can report. `protocol-error` covers a malformed
 * request line; the other values map to the PRD R11 causes.
 */
export type FleetCause =
  | 'docker-unavailable'
  | 'docker-socket-denied'
  | 'docker-api-error'
  | 'image-missing'
  | 'unknown-container'
  | 'container-stopped'
  | 'handshake-timeout'
  | 'rejected-handshake'
  | 'daemon-not-running'
  | 'state-unreadable'
  | 'protocol-error';

export interface FleetRequest {
  v: 1;
  id: string;
  op: FleetOp;
  args: unknown;
}

export interface FleetErrorBody {
  cause: FleetCause;
  message: string;
  hint?: string | undefined;
}

export type FleetResponse =
  | { v: 1; id: string; ok: true; result: unknown }
  | { v: 1; id: string; ok: false; error: FleetErrorBody };

/** Merged view state for one container. */
export type FleetStateView = 'running' | 'stopped' | 'orphaned' | 'not-found';

export interface FleetContainerView {
  id: string;
  shortId: string;
  type: 'docker';
  state: FleetStateView;
  image: string;
  createdAt: string;
  channel: string;
  cause?: 'runtime' | 'daemon-stop' | 'previous-daemon-run' | 'unrecorded';
}

export interface CreateView {
  id: string;
  shortId: string;
  type: 'docker';
  image: string;
  state: 'running';
  createdAt: string;
}

export interface PingView {
  containerId: string;
  shortId: string;
  version: string;
  image: string;
  rttMs: number;
  versionMismatch: boolean;
}

export interface DeleteView {
  containerId: string;
  shortId: string;
  removed: 'container' | 'record-only';
}

export interface DaemonStatusView {
  running: true;
  pid: number;
  channel: string;
  stateDir: string;
  containers: number;
}

export class FleetProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FleetProtocolError';
  }
}

const FLEET_OPS = ['status', 'create', 'list', 'ping', 'delete', 'shutdown'] as const;

const FLEET_CAUSES = [
  'docker-unavailable',
  'docker-socket-denied',
  'docker-api-error',
  'image-missing',
  'unknown-container',
  'container-stopped',
  'handshake-timeout',
  'rejected-handshake',
  'daemon-not-running',
  'state-unreadable',
  'protocol-error',
] as const;

const requestSchema = z.object({
  v: z.literal(PROTOCOL_VERSION),
  id: z.string().min(1),
  op: z.enum(FLEET_OPS),
  args: z.unknown(),
});

const responseSchema = z.discriminatedUnion('ok', [
  z.object({
    v: z.literal(PROTOCOL_VERSION),
    id: z.string().min(1),
    ok: z.literal(true),
    result: z.unknown(),
  }),
  z.object({
    v: z.literal(PROTOCOL_VERSION),
    id: z.string().min(1),
    ok: z.literal(false),
    error: z.object({
      cause: z.enum(FLEET_CAUSES),
      message: z.string(),
      hint: z.string().optional(),
    }),
  }),
]);

/** Encode one protocol line. The newline is part of the frame. */
export function encodeLine(value: FleetRequest | FleetResponse): string {
  return `${JSON.stringify(value)}\n`;
}

function assertLineSize(line: string): void {
  if (Buffer.byteLength(line, 'utf8') > MAX_LINE_BYTES) {
    throw new FleetProtocolError(`Protocol line exceeds ${MAX_LINE_BYTES} bytes`);
  }
}

/** Decode one request line. Throws `FleetProtocolError` on any invalid shape. */
export function decodeRequest(line: string): FleetRequest {
  assertLineSize(line);
  const parsed = requestSchema.safeParse(parseJson(line));
  if (!parsed.success) {
    throw new FleetProtocolError(`Invalid fleet request: ${parsed.error.message}`);
  }
  return parsed.data;
}

/** Decode one response line. Throws `FleetProtocolError` on any invalid shape. */
export function decodeResponse(line: string): FleetResponse {
  assertLineSize(line);
  const parsed = responseSchema.safeParse(parseJson(line));
  if (!parsed.success) {
    throw new FleetProtocolError(`Invalid fleet response: ${parsed.error.message}`);
  }
  return parsed.data;
}

/**
 * Decode a line as either side of the protocol. The `ok` key discriminates a
 * response; a request always carries `op`.
 */
// fallow-ignore-next-line unused-export
export function decodeLine(line: string): FleetRequest | FleetResponse {
  const parsed = parseJson(line);
  const isResponse = typeof parsed === 'object' && parsed !== null && 'ok' in parsed;
  return isResponse ? decodeResponse(line) : decodeRequest(line);
}

/** First 12 characters of a runtime id. */
export function shortIdOf(id: string): string {
  return id.slice(0, 12);
}

function parseJson(line: string): unknown {
  const trimmed = line.trim();
  if (trimmed.length === 0) throw new FleetProtocolError('Protocol line is empty');
  try {
    return JSON.parse(trimmed);
  } catch {
    throw new FleetProtocolError('Protocol line is not valid JSON');
  }
}
