/**
 * Backend credential-owner check.
 *
 * The backend is the only authority for who owns a CLI session. The local
 * auth file stores no owner, so these pure helpers compare the supplied
 * expected owner user ID with the user ID returned by
 * `api.cliAuth.validateSession`.
 */

import type { FunctionReturnType } from 'convex/server';

import type { api } from '../../api.js';
import { sanitizeForTerminal } from '../../utils/terminal-safety.js';

/** The backend answer from `api.cliAuth.validateSession`. */
export type SessionValidation = FunctionReturnType<typeof api.cliAuth.validateSession>;

export type OwnerCheckResult =
  | { readonly ok: true; readonly userId: string; readonly userName?: string | undefined }
  | { readonly ok: false; readonly kind: 'invalid-session'; readonly reason: string }
  | {
      readonly ok: false;
      readonly kind: 'owner-mismatch';
      readonly expectedUserId: string;
      readonly actualUserId: string;
      readonly actualUserName?: string | undefined;
    };

export function checkSessionOwner(
  validation: SessionValidation,
  expectedUserId: string
): OwnerCheckResult {
  if (!validation.valid) {
    return { ok: false, kind: 'invalid-session', reason: validation.reason };
  }
  if (validation.userId !== expectedUserId) {
    return {
      ok: false,
      kind: 'owner-mismatch',
      expectedUserId,
      actualUserId: validation.userId,
      actualUserName: validation.userName,
    };
  }
  return { ok: true, userId: validation.userId, userName: validation.userName };
}

/** The mismatch facts that `formatOwnerMismatchLines` prints. */
type OwnerMismatchDetails = {
  readonly expectedUserId: string;
  readonly actualUserId: string;
  readonly actualUserName?: string | undefined;
};

/**
 * Format the mismatch lines for the terminal.
 *
 * The backend supplies the actual user ID and user name, and the user
 * supplies the expected ID. Sanitize every value here, so no caller can
 * print raw terminal escape sequences from either source.
 */
export function formatOwnerMismatchLines(mismatch: OwnerMismatchDetails): string[] {
  const actualUserId = sanitizeForTerminal(mismatch.actualUserId);
  const actual = mismatch.actualUserName
    ? `${actualUserId} (${sanitizeForTerminal(mismatch.actualUserName)})`
    : actualUserId;
  return [
    '❌ Credential owner mismatch',
    `   Backend credential owner: ${actual}`,
    `   Expected owner: ${sanitizeForTerminal(mismatch.expectedUserId)}`,
  ];
}
