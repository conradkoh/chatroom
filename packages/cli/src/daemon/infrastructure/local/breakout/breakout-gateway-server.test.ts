import { request } from 'node:http';

import { ConvexError } from 'convex/values';
import { describe, expect, it, vi } from 'vitest';

import {
  startBreakoutGatewayServer,
  type BreakoutGatewayServerDeps,
  type BreakoutGatewayServerHandle,
} from './breakout-gateway-server.js';

const SESSION = 'breakout-session-1';
const CHATROOM = 'room1';

interface Reply {
  status: number;
  body: string;
}

/** Minimal HTTP client: no fetch wrapper, so the test asserts the real status line and body. */
function call(
  port: number,
  options: { method?: string; path?: string; body?: string; authorization?: string } = {}
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method: options.method ?? 'POST',
        path: options.path ?? '/v1/handoff',
        headers: {
          ...(options.body !== undefined
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(options.body).toString(),
              }
            : {}),
          ...(options.authorization ? { Authorization: options.authorization } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
        );
      }
    );
    req.on('error', reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

function body(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    chatroomId: CHATROOM,
    senderRole: 'planner',
    targetRole: 'user',
    content: 'done',
    ...overrides,
  });
}

async function start(
  overrides: Partial<BreakoutGatewayServerDeps> = {}
): Promise<{ handle: BreakoutGatewayServerHandle; handoff: ReturnType<typeof vi.fn> }> {
  const handoff = vi.fn(async () => ({ success: true }));
  const handle = await startBreakoutGatewayServer({
    bindHost: '127.0.0.1',
    handoff,
    verifySession: async (chatroomId, sessionId) =>
      chatroomId === CHATROOM && sessionId === SESSION,
    ...overrides,
  });
  return { handle, handoff };
}

describe('startBreakoutGatewayServer', () => {
  it('calls handoff with the bearer session and drops body sessionId and senderAgent', async () => {
    const { handle, handoff } = await start();
    try {
      const reply = await call(handle.port, {
        body: body({ sessionId: 'forged-session', senderAgent: { harness: 'evil' } }),
        authorization: `Bearer ${SESSION}`,
      });

      expect(reply.status).toBe(200);
      expect(JSON.parse(reply.body)).toEqual({ ok: true, data: { success: true } });
      expect(handoff).toHaveBeenCalledWith({
        chatroomId: CHATROOM,
        senderRole: 'planner',
        targetRole: 'user',
        content: 'done',
        sessionId: SESSION,
      });
    } finally {
      await handle.stop();
    }
  });

  it('passes attachedFileIds through', async () => {
    const { handle, handoff } = await start();
    try {
      await call(handle.port, {
        body: body({ attachedFileIds: ['f1', 'f2'] }),
        authorization: `Bearer ${SESSION}`,
      });

      expect(handoff).toHaveBeenCalledWith(
        expect.objectContaining({ attachedFileIds: ['f1', 'f2'] })
      );
    } finally {
      await handle.stop();
    }
  });

  it('passes attachedArtifactIds through', async () => {
    const { handle, handoff } = await start();
    try {
      await call(handle.port, {
        body: body({ attachedArtifactIds: ['a1', 'a2'] }),
        authorization: `Bearer ${SESSION}`,
      });

      expect(handoff).toHaveBeenCalledWith(
        expect.objectContaining({ attachedArtifactIds: ['a1', 'a2'] })
      );
    } finally {
      await handle.stop();
    }
  });

  it('refuses a mismatched bearer with 401 and never calls handoff', async () => {
    const { handle, handoff } = await start();
    try {
      const reply = await call(handle.port, {
        body: body(),
        authorization: 'Bearer other-session',
      });

      expect(reply.status).toBe(401);
      expect(JSON.parse(reply.body)).toEqual({
        ok: false,
        error: {
          code: 'BREAKOUT_GATEWAY_UNAUTHORIZED',
          message: 'Breakout session is not valid for this room',
        },
      });
      expect(handoff).not.toHaveBeenCalled();
    } finally {
      await handle.stop();
    }
  });

  it('refuses a missing bearer with 401 and never calls handoff', async () => {
    const { handle, handoff } = await start();
    try {
      const reply = await call(handle.port, { body: body() });

      expect(reply.status).toBe(401);
      expect(handoff).not.toHaveBeenCalled();
    } finally {
      await handle.stop();
    }
  });

  it('logs an unexpected error on its channel without the bearer or body, then answers 500', async () => {
    const log = vi.fn();
    const { handle } = await start({
      log,
      verifySession: async () => {
        throw new Error('kaboom');
      },
    });
    try {
      const reply = await call(handle.port, {
        body: body({ content: 'secret handoff content' }),
        authorization: `Bearer ${SESSION}`,
      });

      expect(reply.status).toBe(500);
      expect(JSON.parse(reply.body)).toEqual({ ok: false, error: { code: 'internal_error' } });

      const lines = log.mock.calls.map(([message]) => String(message));
      expect(lines.some((line) => line.includes('kaboom'))).toBe(true);
      const logged = lines.join('\n');
      expect(logged).not.toContain(SESSION);
      expect(logged).not.toContain('secret handoff content');
    } finally {
      await handle.stop();
    }
  });

  it('is not a second local web API: every other route is a 404', async () => {
    const { handle } = await start();
    try {
      const paths = ['/', '/health', '/api/harness/history', '/socket.io/?EIO=4&transport=polling'];
      for (const path of paths) {
        const reply = await call(handle.port, { method: 'GET', path });
        expect(reply.status, path).toBe(404);
        expect(JSON.parse(reply.body)).toEqual({
          ok: false,
          error: { code: 'NOT_FOUND', message: 'not found' },
        });
      }
    } finally {
      await handle.stop();
    }
  });

  it('rejects a body over the limit with 413', async () => {
    const { handle, handoff } = await start({ maxBodyBytes: 1024 });
    try {
      const reply = await call(handle.port, {
        body: body({ content: 'x'.repeat(1025) }),
        authorization: `Bearer ${SESSION}`,
      });

      expect(reply.status).toBe(413);
      expect(JSON.parse(reply.body)).toMatchObject({
        ok: false,
        error: { code: 'BREAKOUT_GATEWAY_PAYLOAD_TOO_LARGE' },
      });
      expect(handoff).not.toHaveBeenCalled();
    } finally {
      await handle.stop();
    }
  });

  it('rejects a malformed body with 400', async () => {
    const { handle, handoff } = await start();
    try {
      const reply = await call(handle.port, {
        body: JSON.stringify({ chatroomId: CHATROOM }),
        authorization: `Bearer ${SESSION}`,
      });

      expect(reply.status).toBe(400);
      expect(JSON.parse(reply.body)).toMatchObject({
        ok: false,
        error: { code: 'BREAKOUT_GATEWAY_BAD_REQUEST' },
      });
      expect(handoff).not.toHaveBeenCalled();
    } finally {
      await handle.stop();
    }
  });

  it('returns backend ConvexError codes unchanged in a 200 failure body', async () => {
    const { handle } = await start({
      handoff: async () => {
        throw new ConvexError({ code: 'BREAKOUT_COMMANDS_REQUIRED', message: 'x' });
      },
    });
    try {
      const reply = await call(handle.port, {
        body: body(),
        authorization: `Bearer ${SESSION}`,
      });

      expect(reply.status).toBe(200);
      expect(JSON.parse(reply.body)).toMatchObject({
        ok: false,
        error: { code: 'BREAKOUT_COMMANDS_REQUIRED', message: 'x' },
      });
    } finally {
      await handle.stop();
    }
  });

  it('refuses to bind a wildcard address', async () => {
    await expect(start({ bindHost: '0.0.0.0' })).rejects.toThrow(/wildcard/);
  });
});
