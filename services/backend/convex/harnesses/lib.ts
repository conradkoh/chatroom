/**
 * Daemon-facing harness model catalog endpoints.
 *
 * Serve `HARNESS_MODEL_CATALOG` to authenticated daemons. Claude's list is the
 * authoritative server catalog; the Codex list is a FROZEN COMPATIBILITY / COLD
 * FALLBACK for cold starts and older daemons — live Codex availability comes
 * from the daemon's bundled runtime discovery. Per-harness modules
 * (`codexSdk.ts`, `claudeSdk.ts`) each expose
 * `api.harnesses.<harness>.listModels`.
 */

import { SessionIdArg } from 'convex-helpers/server/sessions';

import {
  HARNESS_MODEL_CATALOG,
  type CatalogBackedHarness,
} from '../../src/domain/entities/harness/model-catalog';
import { query } from '../_generated/server';
import { requireSession } from '../auth/session';

/**
 * Query factory for `api.harnesses.<harness>.listModels`.
 *
 * The catalog is global (not machine-scoped), so only a valid session is
 * required — the daemon passes its boot-time session id. The static response is
 * unchanged: it remains consumable by older daemons and by a cold Codex start.
 */
export function createHarnessListModelsQuery(harness: CatalogBackedHarness) {
  return query({
    args: { ...SessionIdArg },
    handler: async (ctx, args) => {
      await requireSession(ctx, args.sessionId);
      return [...(HARNESS_MODEL_CATALOG[harness] ?? [])];
    },
  });
}
