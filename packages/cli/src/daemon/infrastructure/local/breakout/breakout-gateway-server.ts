/**
 * The breakout handoff gateway: one authenticated route from a room container to the daemon.
 *
 * The daemon stays the lifecycle owner. The only side effect is the injected `handoff`, which is
 * the unchanged `CliGatewayService.handoff` — so the durable task record and the task-inbox sync
 * happen before the room's CLI call returns. Nothing else about the local web API is reachable:
 * every other path, including the Socket.IO endpoint, is a 404.
 *
 * Authentication is the room's own `CHATROOM_BREAKOUT_SESSION` bearer. The daemon forms the session
 * from the header, so a room can never speak for another room.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { z } from 'zod';

import { BREAKOUT_GATEWAY_ERROR_CODES } from '../../../../infrastructure/cli-gateway/breakout-gateway-error-codes.js';
import type { CliGatewayService } from '../../../services/cli-gateway-service/index.js';
import { normalizeError } from '../../socket/normalize-error.js';

const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;
const HANDOFF_PATH = '/v1/handoff';

export interface BreakoutGatewayServerDeps {
  /** `127.0.0.1` (darwin/win32) or the Docker bridge gateway IP (linux). Never a wildcard. */
  bindHost: string;
  handoff: CliGatewayService['handoff'];
  verifySession: (chatroomId: string, sessionId: string) => Promise<boolean>;
  maxBodyBytes?: number;
  log?: (message: string) => void;
}

export interface BreakoutGatewayServerHandle {
  port: number;
  stop(): Promise<void>;
}

const handoffBodySchema = z.object({
  chatroomId: z.string().min(1),
  senderRole: z.string().min(1),
  targetRole: z.string().min(1),
  content: z.string(),
  attachedFileIds: z.array(z.string()).optional(),
  attachedArtifactIds: z.array(z.string()).optional(),
});

type HandoffBody = z.infer<typeof handoffBodySchema>;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function bearerSession(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return undefined;
  const value = header.slice('Bearer '.length).trim();
  return value.length > 0 ? value : undefined;
}

type BodyRead = { ok: true; body: string } | { ok: false; tooLarge: true };

function readBody(req: IncomingMessage, maxBodyBytes: number): Promise<BodyRead> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBodyBytes) {
        settled = true;
        resolve({ ok: false, tooLarge: true });
        req.resume(); // drain the rest without buffering
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve({ ok: true, body: Buffer.concat(chunks).toString('utf8') });
    });
    req.on('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

/** True when the declared length already exceeds the limit, so the body is never buffered. */
function declaredTooLarge(req: IncomingMessage, maxBodyBytes: number): boolean {
  const declared = Number(req.headers['content-length'] ?? '0');
  return Number.isFinite(declared) && declared > maxBodyBytes;
}

function rejectTooLarge(res: ServerResponse, maxBodyBytes: number): void {
  sendJson(res, 413, {
    ok: false,
    error: {
      code: BREAKOUT_GATEWAY_ERROR_CODES.payloadTooLarge,
      message: `Request body exceeds ${maxBodyBytes} bytes`,
    },
  });
}

/** Reads the body within the limit, or answers 413 and returns null. */
async function readLimitedBody(
  req: IncomingMessage,
  res: ServerResponse,
  maxBodyBytes: number
): Promise<string | null> {
  if (declaredTooLarge(req, maxBodyBytes)) {
    rejectTooLarge(res, maxBodyBytes);
    req.resume();
    return null;
  }
  const read = await readBody(req, maxBodyBytes);
  if (!read.ok) {
    rejectTooLarge(res, maxBodyBytes);
    return null;
  }
  return read.body;
}

function parseHandoffBody(raw: string): HandoffBody | null {
  try {
    return handoffBodySchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

function isHandoffRequest(req: IncomingMessage): boolean {
  return (
    req.method === 'POST' && new URL(req.url ?? '/', 'http://127.0.0.1').pathname === HANDOFF_PATH
  );
}

/** The bearer, verified against the room's record; answers 401 and returns null otherwise. */
async function authenticate(
  req: IncomingMessage,
  res: ServerResponse,
  deps: BreakoutGatewayServerDeps,
  chatroomId: string
): Promise<string | null> {
  const session = bearerSession(req);
  if (session && (await deps.verifySession(chatroomId, session))) return session;
  sendJson(res, 401, {
    ok: false,
    error: {
      code: BREAKOUT_GATEWAY_ERROR_CODES.unauthorized,
      message: 'Breakout session is not valid for this room',
    },
  });
  return null;
}

type PreparedRequest = { ok: true; body: HandoffBody; session: string } | { ok: false };

/** Body and session, or a written error response. */
async function prepare(
  req: IncomingMessage,
  res: ServerResponse,
  deps: BreakoutGatewayServerDeps,
  maxBodyBytes: number
): Promise<PreparedRequest> {
  const raw = await readLimitedBody(req, res, maxBodyBytes);
  if (raw === null) return { ok: false };
  const body = parseHandoffBody(raw);
  if (!body) {
    sendJson(res, 400, {
      ok: false,
      error: { code: BREAKOUT_GATEWAY_ERROR_CODES.badRequest, message: 'Invalid handoff body' },
    });
    return { ok: false };
  }
  const session = await authenticate(req, res, deps, body.chatroomId);
  return session ? { ok: true, body, session } : { ok: false };
}

/** Runs the daemon handoff and answers in the Socket.IO acknowledgement shape. */
async function respondWithHandoff(
  res: ServerResponse,
  deps: BreakoutGatewayServerDeps,
  request: { body: HandoffBody; session: string }
): Promise<void> {
  // The daemon forms the session from the bearer; any body sessionId/senderAgent is dropped here.
  try {
    const data = await deps.handoff({ ...request.body, sessionId: request.session });
    sendJson(res, 200, { ok: true, data });
  } catch (error) {
    // Same shape and codes as the Socket.IO acknowledgement path.
    sendJson(res, 200, { ok: false, error: normalizeError(error) });
  }
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: BreakoutGatewayServerDeps,
  maxBodyBytes: number
): Promise<void> {
  if (!isHandoffRequest(req)) {
    sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: 'not found' } });
    return;
  }
  const prepared = await prepare(req, res, deps, maxBodyBytes);
  if (!prepared.ok) return;
  await respondWithHandoff(res, deps, prepared);
}

function assertNotWildcard(bindHost: string): void {
  if (!bindHost || bindHost === '0.0.0.0' || bindHost === '::') {
    throw new Error(`breakout gateway must not bind a wildcard address (got ${bindHost})`);
  }
}

/** Listens on an ephemeral port and returns it. */
async function listenOn(
  server: ReturnType<typeof createServer>,
  bindHost: string
): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, bindHost, () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('failed to resolve gateway address');
  return (address as AddressInfo).port;
}

function closeServer(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    server.closeAllConnections();
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

/** A short message for the log line: never the request body, the bearer or the handoff content. */
function unexpectedErrorText(error: unknown): string {
  return error instanceof Error ? error.message : 'non-error thrown';
}

export async function startBreakoutGatewayServer(
  deps: BreakoutGatewayServerDeps
): Promise<BreakoutGatewayServerHandle> {
  assertNotWildcard(deps.bindHost);
  const maxBodyBytes = deps.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const log = deps.log ?? (() => undefined);
  const server = createServer((req, res) => {
    void handleRequest(req, res, deps, maxBodyBytes).catch((error: unknown) => {
      // Unexpected (for example a throwing `verifySession`). Log the message only: never the
      // bearer, the request body or the handoff content.
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      log(`unexpected error on ${req.method ?? '?'} ${pathname}: ${unexpectedErrorText(error)}`);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: { code: 'internal_error' } });
    });
  });

  const port = await listenOn(server, deps.bindHost);
  // The channel prefix is added by the daemon (`[BreakoutGateway] ...`); never log the token.
  log(`listening on ${deps.bindHost}:${port}`);

  return {
    port,
    stop: () => closeServer(server),
  };
}
