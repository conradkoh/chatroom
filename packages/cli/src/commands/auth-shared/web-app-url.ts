/**
 * Shared webapp URL resolution for browser-facing auth commands.
 *
 * `chatroom auth login` and `chatroom auth login-url` both send the user to a
 * webapp page. The production Convex deployment resolves to the production
 * webapp. Any other backend requires `CHATROOM_WEB_URL`.
 */

import { getConvexUrl } from '../../infrastructure/convex/client.js';
import type { ProcessOps } from '../auth-login/deps.js';

/** The hosted production Convex deployment. */
export const PRODUCTION_CONVEX_URL = 'https://chatroom-cloud.duskfare.com';

/** The hosted production webapp. */
export const PRODUCTION_WEBAPP_URL = 'https://chatroom.duskfare.com';

/** Minimal process surface needed to resolve the webapp URL. */
export interface WebAppUrlDeps {
  process: Pick<ProcessOps, 'env' | 'exit'>;
}

/**
 * Get the webapp URL for a browser-facing auth page.
 *
 * For the production Convex URL, uses the production webapp.
 * For any other Convex URL, requires CHATROOM_WEB_URL to be set explicitly.
 */
export function getWebAppUrl(d: WebAppUrlDeps): string {
  const convexUrl = getConvexUrl();

  // Production Convex → Production webapp
  if (convexUrl === PRODUCTION_CONVEX_URL) {
    return PRODUCTION_WEBAPP_URL;
  }

  // Non-production: require explicit CHATROOM_WEB_URL
  const webAppUrlOverride = d.process.env.CHATROOM_WEB_URL;
  if (webAppUrlOverride) {
    return webAppUrlOverride;
  }

  // Error: non-production Convex URL without CHATROOM_WEB_URL
  console.error(`\n${'═'.repeat(50)}`);
  console.error(`❌ CHATROOM_WEB_URL Required`);
  console.error(`${'═'.repeat(50)}`);
  console.error(`\nYou are using a non-production Convex backend:`);
  console.error(`   CHATROOM_CONVEX_URL=${convexUrl}`);
  console.error(`\nTo authenticate with a local/dev backend, you must also set`);
  console.error(`the webapp URL where the auth page is hosted:`);
  console.error(`\n   CHATROOM_WEB_URL=http://localhost:3000 \\`);
  console.error(`   CHATROOM_CONVEX_URL=${convexUrl} \\`);
  console.error(`   chatroom auth login`);
  console.error(`\n${'═'.repeat(50)}\n`);
  d.process.exit(1);
  return ''; // unreachable in production, needed for type safety in tests
}

/** True when the value is an absolute http or https URL. */
export function isAbsoluteHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Formats an 8-character login code with a dash after the fourth character. */
export function formatLoginCode(code: string): string {
  if (code.length !== 8) return code;
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/**
 * Build a one-time login URL with the code in the fragment.
 *
 * The fragment never reaches the webapp server, a proxy, or a Referer header.
 * Exactly one slash separates the webapp origin from `/login/code`.
 */
export function buildLoginUrl(webAppUrl: string, code: string): string {
  return `${webAppUrl.replace(/\/+$/, '')}/login/code#code=${formatLoginCode(code)}`;
}
