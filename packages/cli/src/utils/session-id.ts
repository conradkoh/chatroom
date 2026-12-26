/**
 * Daemon session id helpers — the plain-string session id and its branded cast at the Convex boundary.
 */

import type { SessionId as ConvexSessionId } from 'convex-helpers/server/sessions';

/**
 * Session ID passed to Convex mutations/queries. A plain string from local
 * storage (the backend validates it as `v.string()`).
 */
export type SessionId = string;

/**
 * Cast the daemon's plain-string session id to convex-helpers' branded type
 * at the api boundary. The backend validates session ids as plain strings, so
 * this downcast is runtime-safe; it exists only to satisfy the branded type
 * that `SessionIdArg`-based function args carry.
 */
export function asConvexSessionId(sessionId: SessionId): ConvexSessionId {
  return sessionId as ConvexSessionId;
}
