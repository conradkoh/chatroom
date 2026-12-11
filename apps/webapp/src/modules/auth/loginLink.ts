/**
 * The fragment intent read from /login/code#code=...
 * A code is `valid` only when it is exactly 8 A-Z0-9 characters after
 * upper-casing and removing spaces and dashes.
 */
export type LoginLinkIntent = { kind: 'valid'; code: string } | { kind: 'malformed'; code: string };

export type LoginCodeFailure =
  'expired' | 'invalid' | 'malformed' | 'rate_limited' | 'account_missing' | 'network' | 'disabled';

/**
 * Reads the code entry from a location hash. Returns null when there is no code entry.
 * Exported for the unit tests and the documented module contract.
 */
// fallow-ignore-next-line unused-export
export function parseLoginLinkFragment(hash: string): LoginLinkIntent | null {
  const raw = hash ? new URLSearchParams(hash.replace(/^#/, '')).get('code') : null;
  if (!raw) return null;
  const code = raw.replace(/[\s-]/g, '').toUpperCase();
  return /^[A-Z0-9]{8}$/.test(code) ? { kind: 'valid', code } : { kind: 'malformed', code };
}

/** Reads the fragment from the browser. Safe on the server and idempotent under Strict Mode. */
export function readLoginLinkIntent(): LoginLinkIntent | null {
  if (typeof window === 'undefined') return null;
  return parseLoginLinkFragment(window.location.hash);
}

/** Removes the fragment from the address bar without a navigation. Idempotent. */
export function clearLoginLinkFragment(): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  if (url.hash === '') return;
  url.hash = '';
  window.history.replaceState({}, '', url.toString());
}

const FAILURE_BY_REASON: Record<string, LoginCodeFailure> = {
  code_expired: 'expired',
  invalid_code: 'invalid',
  rate_limited: 'rate_limited',
  user_not_found: 'account_missing',
  feature_disabled: 'disabled',
};

/** Maps a verifyLoginCode reason to a rendered failure. Unknown reasons are network failures. */
export function mapVerifyFailure(reason: string | undefined): LoginCodeFailure {
  return (reason && FAILURE_BY_REASON[reason]) || 'network';
}

/** Formats the rate-limit wait as m:ss. 872 becomes "14:32". */
export function formatRetryWait(seconds: number): string {
  const safe = Math.max(0, Math.ceil(seconds));
  const minutes = Math.floor(safe / 60);
  const rest = safe % 60;
  return `${minutes}:${rest.toString().padStart(2, '0')}`;
}

const FAILURE_MESSAGE: Record<LoginCodeFailure, string | null> = {
  expired:
    'This login link expired after 1 minute. Run "chatroom auth login-url" to create a new link.',
  invalid:
    'This login link is no longer valid. It may already have been used. Run "chatroom auth login-url" to create a new link.',
  malformed: 'This login link is not valid. Run "chatroom auth login-url" to create a new link.',
  account_missing: 'This login link belongs to an account that no longer exists.',
  network:
    'Could not verify the login link. Check your connection, then try again or run "chatroom auth login-url" for a new link.',
  disabled: 'Login is disabled on this deployment.',
  rate_limited: null,
};

/** The rendered copy for a link failure. Rate limiting shows the backend message instead. */
export function loginLinkFailureMessage(failure: LoginCodeFailure): string | null {
  return FAILURE_MESSAGE[failure];
}
