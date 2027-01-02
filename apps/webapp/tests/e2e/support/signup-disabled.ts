/**
 * Text `auth.loginAnon` emits for a SIGNUP_DISABLED rejection. The upstream auth fixture
 * watches the same signal in browser logs; this module classifies the backend error.
 */
const SIGNUP_DISABLED_SIGNAL = /SIGNUP_DISABLED|Self-signup is not enabled/;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Reads `data.code` from a ConvexError payload without trusting the error shape. */
function convexErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('data' in error)) return undefined;
  const data = (error as { data?: unknown }).data;
  if (typeof data !== 'object' || data === null || !('code' in data)) return undefined;
  const code = (data as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

/** True when a rejection from `auth.loginAnon` reports SIGNUP_DISABLED. */
export function isSignupDisabledError(error: unknown): boolean {
  if (convexErrorCode(error) === 'SIGNUP_DISABLED') return true;
  return SIGNUP_DISABLED_SIGNAL.test(errorMessage(error));
}
