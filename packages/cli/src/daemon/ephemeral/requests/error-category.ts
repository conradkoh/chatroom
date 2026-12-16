/**
 * Host failure cause to backend error category.
 *
 * The host sends only a category. The backend owns the user-facing copy, so
 * host text can never reach the UI. The three time causes (`no-host`,
 * `host-lost`, `setup-timeout`) are written only by the backend sweep and are
 * never produced here. Every workspace category carries no failed step.
 */

import type { EphemeralStartError } from '@workspace/backend/src/domain/entities/ephemeral-start.js';

export interface StartCategory {
  errorCategory: EphemeralStartError;
}

/** The host-owned workspace categories. */
export type HostStartCause =
  'workspace-missing' | 'workspace-copy-failed' | 'workspace-register-failed';

/** Map one host workspace cause to its terminal category. */
export function categoryFor(cause: HostStartCause): StartCategory {
  return { errorCategory: cause };
}
