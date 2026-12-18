import type { SessionId } from 'convex-helpers/server/sessions';

import { promoteSessionToSystemAdmin } from './convex-client';
import { convexUrlOverrideInstructions, getConvexUrl, getLocalDeployment } from './env';

const SETUP_INSTRUCTIONS =
  'E2E admin seeding is not enabled on this Convex deployment.\n' +
  'Run: cd services/backend && npx convex env set E2E_SEEDING_ENABLED true\n' +
  'Ensure the deployment matches NEXT_PUBLIC_CONVEX_URL in apps/webapp/.env.local';

/**
 * Cold-start: the Playwright webServer probe only waits for Next.js, so the
 * first `convex dev` deploy (which pushes the seeding function asynchronously)
 * can still be in flight when admin tests begin. Treat a missing function as a
 * transient deploy race and retry briefly.
 */
const DEPLOY_RACE_TIMEOUT_MS = 60_000;
const RETRY_INTERVAL_MS = 2_000;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | null {
  const data = (error as { data?: { code?: unknown } } | undefined)?.data;
  return typeof data?.code === 'string' ? data.code : null;
}

function isSeedingDisabled(error: unknown): boolean {
  if (errorCode(error) === 'FORBIDDEN') return true;
  // Fallback for deployments running the pre-follow-up backend, whose
  // `message` still mentions the gate.
  return errorMessage(error).includes('FORBIDDEN');
}

function isDeployRace(error: unknown): boolean {
  return errorMessage(error).includes('Could not find public function');
}

function convexErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('data' in error)) return undefined;
  const data = (error as { data?: unknown }).data;
  if (typeof data !== 'object' || data === null || !('code' in data)) return undefined;
  const code = (data as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * True when the deployment rejected the probe because the browser session was created on a
 * different deployment. That is the `NOT_AUTHENTICATED` / missing-session failure the URL
 * override prevents.
 */
export function isSessionMismatchError(error: unknown): boolean {
  if (convexErrorCode(error) === 'NOT_AUTHENTICATED') return true;
  const message = errorMessage(error);
  return (
    message.includes('NOT_AUTHENTICATED') ||
    message.includes('Not authenticated') ||
    message.includes('Session has no user')
  );
}

export function sessionMismatchMessage(reachedUrl: string, localUrl: string | undefined): string {
  return [
    `E2E seeding reached ${reachedUrl}, but the test session is not authenticated there.`,
    'The webapp and the seeding client must use the same Convex deployment.',
    localUrl
      ? `The local deployment URL is ${localUrl}.`
      : 'Read the local Convex URL from the `pnpm dev` output.',
    ...convexUrlOverrideInstructions(localUrl),
  ].join('\n');
}

/**
 * Fail-fast guard for the admin specs: verifies the E2E seeding mutation is
 * actually enabled on the Convex deployment before tests run, so a missing
 * `E2E_SEEDING_ENABLED` surfaces as an actionable error instead of an opaque
 * Convex FORBIDDEN rejection.
 *
 * The probe session is a real, already-authenticated session (the caller's own),
 * so when the gate is enabled the call succeeds and promotes it.
 */
export async function assertE2eSeedingEnabled(probeSessionId: SessionId): Promise<void> {
  const deadline = Date.now() + DEPLOY_RACE_TIMEOUT_MS;
  for (;;) {
    try {
      await promoteSessionToSystemAdmin(probeSessionId);
      return;
    } catch (error) {
      if (isSeedingDisabled(error)) {
        throw new Error(SETUP_INSTRUCTIONS);
      }
      if (isSessionMismatchError(error)) {
        throw new Error(sessionMismatchMessage(getConvexUrl(), getLocalDeployment()?.url));
      }
      if (isDeployRace(error) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_INTERVAL_MS));
        continue;
      }
      throw error;
    }
  }
}
