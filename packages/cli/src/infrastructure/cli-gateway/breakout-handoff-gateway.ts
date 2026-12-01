/**
 * Container-side client for the daemon's breakout handoff gateway.
 *
 * A room container can dial exactly one host endpoint: `POST {CHATROOM_BREAKOUT_GATEWAY_URL}/v1/handoff`
 * with its own `CHATROOM_BREAKOUT_SESSION` bearer. The body never carries a session or a sender
 * agent; the daemon forms the session from the bearer.
 *
 * A daemon that is down or unreachable is a hard failure: the handoff was not recorded and the
 * caller must see `BREAKOUT_GATEWAY_UNAVAILABLE`. There is no local retry and no Convex fallback —
 * the daemon owns the lifecycle (durable task record + task-inbox sync).
 */

import { BREAKOUT_GATEWAY_ERROR_CODES } from './breakout-gateway-error-codes.js';
import { LocalDaemonServerError } from '../../commands/diagnostics/local-daemon.js';
import type { HandoffGatewayOps, HandoffResult } from '../../commands/handoff/deps.js';

type HandoffArgs = Parameters<HandoffGatewayOps['handoff']>[0];

type GatewayBody =
  | { ok: true; data: HandoffResult }
  | {
      ok: false;
      error: { message?: string | undefined; code?: string | undefined; details?: unknown };
    };

const UNAVAILABLE_MESSAGE =
  'Breakout gateway unavailable [BREAKOUT_GATEWAY_UNAVAILABLE]: the host daemon is unreachable, so the handoff was not recorded. Retry after the daemon restarts.';

function unavailable(message: string = UNAVAILABLE_MESSAGE): LocalDaemonServerError {
  return new LocalDaemonServerError({
    code: BREAKOUT_GATEWAY_ERROR_CODES.unavailable,
    message,
  });
}

/** The wire request: the body never carries `sessionId` or `senderAgent`. */
function requestBody(args: HandoffArgs): Record<string, unknown> {
  return {
    chatroomId: args.chatroomId,
    senderRole: args.senderRole,
    targetRole: args.targetRole,
    content: args.content,
    ...(args.attachedFileIds ? { attachedFileIds: args.attachedFileIds } : {}),
    ...(args.attachedArtifactIds ? { attachedArtifactIds: args.attachedArtifactIds } : {}),
  };
}

async function post(
  fetchImpl: typeof fetch,
  url: string,
  args: HandoffArgs,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    return await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${args.sessionId}`,
      },
      body: JSON.stringify(requestBody(args)),
      signal: controller.signal,
    });
  } catch {
    throw unavailable();
  } finally {
    clearTimeout(timer);
  }
}

async function readGatewayBody(response: Response): Promise<GatewayBody> {
  try {
    return (await response.json()) as GatewayBody;
  } catch {
    throw unavailable(`Breakout gateway returned ${response.status} without a readable body.`);
  }
}

export function createBreakoutHandoffGateway(deps: {
  url: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}): HandoffGatewayOps {
  const endpoint = `${deps.url.replace(/\/+$/, '')}/v1/handoff`;
  const fetchImpl = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 30_000;

  return {
    async handoff(args) {
      const body = await readGatewayBody(await post(fetchImpl, endpoint, args, timeoutMs));
      if (!body.ok) throw new LocalDaemonServerError(body.error);
      return body.data;
    },
  };
}
