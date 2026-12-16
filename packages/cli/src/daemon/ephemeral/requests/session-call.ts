/**
 * The stored-session caller both request clients share.
 *
 * The workspace host daemon resolves the CLI session on every call, because the
 * user may sign in or sign out while it runs. No session is a typed error for a
 * claim-bound call; `claimNext` handles the absent case itself.
 */

import type { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

export interface SessionCall {
  client: ConvexHttpClient;
  sessionId: SessionId;
}

export interface SessionCallDeps {
  getSessionId: () => Promise<SessionId | null>;
  getClient: () => Promise<ConvexHttpClient>;
}

/** Resolve the stored session when one exists. A claim without one returns null. */
export async function optionalSession(deps: SessionCallDeps): Promise<SessionCall | null> {
  const sessionId = await deps.getSessionId();
  if (sessionId === null) return null;
  return { client: await deps.getClient(), sessionId };
}

/** Build the shared session resolver for one request client. */
export function createSessionCaller(deps: SessionCallDeps): () => Promise<SessionCall> {
  return async function withSession(): Promise<SessionCall> {
    const sessionId = await deps.getSessionId();
    if (sessionId === null) {
      throw new Error('No stored CLI session for the backend.');
    }
    return { client: await deps.getClient(), sessionId };
  };
}
