/**
 * Convex URL scope key.
 *
 * The main daemon PID file and the per-backend fleet root share one value: the
 * first 8 hex characters of SHA-256 of the Convex URL. Keep one helper so the
 * two layouts cannot drift apart.
 */

import { createHash } from 'node:crypto';

import { getConvexUrl } from './client.js';

/** First 8 hex characters of SHA-256 of the Convex URL. */
export function convexUrlScopeHash(convexUrl: string = getConvexUrl()): string {
  return createHash('sha256').update(convexUrl).digest('hex').substring(0, 8);
}
