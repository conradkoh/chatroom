import { describe, expect, it, vi } from 'vitest';

import { createBreakoutHandoffGateway } from './breakout-handoff-gateway.js';
import type { BreakoutGatewayServerHandle } from '../../daemon/infrastructure/local/breakout/breakout-gateway-server.js';
import { startBreakoutGatewayServer } from '../../daemon/infrastructure/local/breakout/breakout-gateway-server.js';

const SESSION = 'breakout-session-1';
const CHATROOM = 'room1';

const ARGS = {
  sessionId: SESSION,
  chatroomId: CHATROOM,
  senderRole: 'planner',
  content: 'done',
  targetRole: 'user',
};

interface Captured {
  authorization: string | undefined;
  body: Record<string, unknown>;
}

async function startGateway(): Promise<{
  handle: BreakoutGatewayServerHandle;
  captured: Captured[];
}> {
  const captured: Captured[] = [];
  const handle = await startBreakoutGatewayServer({
    bindHost: '127.0.0.1',
    handoff: async (args) => {
      captured.push(args as unknown as Captured);
      return { success: true };
    },
    verifySession: async (chatroomId, sessionId) =>
      chatroomId === CHATROOM && sessionId === SESSION,
  });
  return { handle, captured };
}

/** The gateway body the daemon receives, captured by wrapping the real server's fetch call. */
function captureBody(fetchImpl: typeof fetch): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    lastBody = JSON.parse(String(init?.body));
    lastAuthorization = (init?.headers as Record<string, string>)['Authorization'];
    return fetchImpl(input, init);
  }) as typeof fetch;
}

let lastBody: Record<string, unknown> = {};
let lastAuthorization: string | undefined;

describe('createBreakoutHandoffGateway', () => {
  it('round-trips a handoff and sends the session as the bearer, never in the body', async () => {
    const { handle, captured } = await startGateway();
    try {
      const gateway = createBreakoutHandoffGateway({
        url: `http://127.0.0.1:${handle.port}/`,
        fetch: captureBody(fetch),
      });

      await expect(gateway.handoff(ARGS)).resolves.toEqual({ success: true });

      expect(lastAuthorization).toBe(`Bearer ${SESSION}`);
      expect(lastBody).toEqual({
        chatroomId: CHATROOM,
        senderRole: 'planner',
        targetRole: 'user',
        content: 'done',
      });
      expect(lastBody).not.toHaveProperty('sessionId');
      expect(lastBody).not.toHaveProperty('senderAgent');
      expect(captured).toHaveLength(1);
    } finally {
      await handle.stop();
    }
  });

  it('forwards attached document ids on the wire body', async () => {
    const fetchImpl = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      lastBody = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ ok: true, data: { success: true } }));
    });
    const gateway = createBreakoutHandoffGateway({
      url: 'http://127.0.0.1:1',
      fetch: fetchImpl as unknown as typeof fetch,
    });

    await gateway.handoff({ ...ARGS, attachedArtifactIds: ['a1', 'a2'] });

    expect(lastBody).toMatchObject({ attachedArtifactIds: ['a1', 'a2'] });
  });

  it('reports BREAKOUT_GATEWAY_UNAVAILABLE when the gateway is unreachable', async () => {
    // Port 1 is never a listener; the connection is refused immediately.
    const gateway = createBreakoutHandoffGateway({ url: 'http://127.0.0.1:1' });

    await expect(gateway.handoff(ARGS)).rejects.toMatchObject({
      code: 'BREAKOUT_GATEWAY_UNAVAILABLE',
    });
  });

  it('reports BREAKOUT_GATEWAY_UNAVAILABLE on a timeout', async () => {
    const hangingFetch = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        })
    );
    const gateway = createBreakoutHandoffGateway({
      url: 'http://127.0.0.1:1',
      timeoutMs: 5,
      fetch: hangingFetch as unknown as typeof fetch,
    });

    await expect(gateway.handoff(ARGS)).rejects.toMatchObject({
      code: 'BREAKOUT_GATEWAY_UNAVAILABLE',
    });
  });

  it('passes a backend failure body through with its code', async () => {
    const gateway = createBreakoutHandoffGateway({
      url: 'http://127.0.0.1:1',
      fetch: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              ok: false,
              error: { code: 'BREAKOUT_ROOM_MISMATCH', message: 'wrong room' },
            }),
            { status: 200 }
          )
      ) as unknown as typeof fetch,
    });

    await expect(gateway.handoff(ARGS)).rejects.toMatchObject({
      code: 'BREAKOUT_ROOM_MISMATCH',
      message: 'wrong room',
    });
  });
});
