/**
 * Backend delete failure classification.
 *
 * The outbox retries a transient failure and drops a permanent one. A type
 * conflict or a foreign owner is permanent: the retry can never succeed, and
 * retrying it forever would fill the fleet log. A network failure or a missing
 * session is retryable: the same entry succeeds once the backend or the login
 * returns.
 */

import { getConvexErrorCode, getErrorMessage } from '../../../utils/convex-error.js';

/** A retryable failure that the caller raised on purpose. */
export class MachineSyncRetryable extends Error {
  readonly retryAfterMs: number | undefined;

  constructor(message: string, retryAfterMs?: number) {
    super(message);
    this.name = 'MachineSyncRetryable';
    this.retryAfterMs = retryAfterMs;
  }
}

export type FailureClass = 'permanent' | 'retryable' | 'converged';

/** The backend refused the write for a reason that a retry cannot change. */
const PERMANENT_CODES: ReadonlySet<string> = new Set([
  'MACHINE_TYPE_CONFLICT',
  'NOT_AUTHORIZED_MACHINE',
  'VALIDATION_ERROR',
]);

/** The backend already reached the wanted outcome. */
const CONVERGED_CODES: ReadonlySet<string> = new Set(['MACHINE_NOT_FOUND']);

/** Classify one backend delete attempt failure. An unknown failure is retryable. */
export function classifyFailure(error: unknown): FailureClass {
  const code = getConvexErrorCode(error);
  if (code !== undefined) {
    if (PERMANENT_CODES.has(code)) return 'permanent';
    if (CONVERGED_CODES.has(code)) return 'converged';
  }
  return 'retryable';
}

/** One-line description for the outbox `lastError` field and the fleet log. */
export function describeFailure(error: unknown): string {
  return getErrorMessage(error);
}
