import type { SignupMethod } from './signupMethods';

/**
 * Runtime feature flags for the backend.
 *
 * Webapp import rule (`apps/webapp/`):
 * - The webapp may read the constant `featureFlags.disableLogin`. It is static, not env-derived.
 * - The webapp must NOT call `isSignupAllowed`, `isSelfSignupAllowed`, `isInviteSignupAllowed`, or
 *   `getAllowedSignupMethods` (from `config/signupMethods`), and must NOT read
 *   `featureFlags.allowedSignupMethods`. Those read this runtime's env (`CONVEX_CLOUD_URL`,
 *   `E2E_SEEDING_ENABLED`), which the browser bundle does not have, so in the browser they always
 *   answer invite-only.
 * - To learn which signup methods the deployment accepts, the webapp reads `api.appinfo.get`
 *   (`allowedSignupMethods`), which is the backend's resolved decision.
 * - The webapp must NOT read `featureFlags.promptRecordCaptureFromMs` either. It is a
 *   backend-only activation cutoff; captured prompt records render regardless of flag state.
 *
 * Runtime env contract (the Convex function runtime):
 * - `CONVEX_CLOUD_URL` and `CONVEX_SITE_URL` are set by the platform or the self-hosting
 *   operator for this deployment. Request data cannot set them.
 * - `CONVEX_DEPLOYMENT` is NOT set in the function runtime, and `NODE_ENV` is `production`.
 *   Never branch on either of them.
 * - `E2E_SEEDING_ENABLED=true` is an explicit operator opt-in for CI and disposable deployments.
 *
 * Signup policy: self signup is allowed when E2E seeding is enabled, or when the deployment
 * advertises a loopback `http` origin (a local instance such as `pnpm local`). Everything else,
 * including hosted `https://*.convex.cloud` deployments and missing or malformed values, is
 * invite-only.
 */

/**
 * True only for an `http:` URL whose hostname is `localhost`, `[::1]`, or `127.a.b.c` with every
 * octet <= 255. `https:`, wildcard or suffix hosts (`http://127.0.0.1.evil.com`) are rejected.
 * Only the parsed host decides: `http://evil.com@127.0.0.1:3210` is loopback by hostname.
 */
// The branch count is intentional: each guard is a fail-closed rule for a distinct hostile input
// (absent, unparseable, non-http, non-loopback host). Kept in one place so the policy is auditable.
// fallow-ignore-next-line complexity
function isLoopbackHttpOrigin(raw: string | undefined): boolean {
  if (!raw) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:') return false;
  const host = url.hostname;
  if (host === 'localhost' || host === '[::1]') return true;
  const match = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  return match !== null && match.slice(1).every((octet) => Number(octet) <= 255);
}

/**
 * Signup methods allowed for a given backend runtime environment. Fails closed to invite-only.
 */
// Exported so config/featureFlags.spec.ts can cover every branch without
// mutating process state; the getter below is the only runtime consumer.
// fallow-ignore-next-line unused-export
export function getAllowedSignupMethodsForEnvironment(env: {
  convexCloudUrl: string | undefined;
  e2eSeedingEnabled: string | undefined;
}): SignupMethod[] {
  if (env.e2eSeedingEnabled === 'true') {
    return ['self', 'invite'];
  }
  if (isLoopbackHttpOrigin(env.convexCloudUrl)) {
    return ['self', 'invite'];
  }
  return ['invite'];
}

/**
 * Prompt-record capture activation cutoff, in epoch milliseconds.
 *
 * Present and a finite positive integer → capture is enabled for compositions and
 * messages created at or after the cutoff. Absent, empty or malformed → capture is
 * disabled (the safe default). To pause capture, remove the value; to resume, restore
 * the same epoch so historical messages never gain text from a redelivery.
 *
 * Exported so config/featureFlags.spec.ts can cover every branch without mutating
 * process state; the getter below is the only runtime consumer.
 */
// fallow-ignore-next-line unused-export complexity
export function parsePromptRecordCaptureFromMs(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

export const featureFlags = {
  disableLogin: false,
  /** null or [] = signups disabled. ['invite'] = invite-only registration. */
  get allowedSignupMethods(): SignupMethod[] | null {
    return getAllowedSignupMethodsForEnvironment({
      convexCloudUrl: process.env.CONVEX_CLOUD_URL,
      e2eSeedingEnabled: process.env.E2E_SEEDING_ENABLED,
    });
  },
  /** null = prompt-record capture disabled. Read on every access, never cached. */
  get promptRecordCaptureFromMs(): number | null {
    return parsePromptRecordCaptureFromMs(process.env.PROMPT_RECORD_CAPTURE_FROM_MS);
  },
};
