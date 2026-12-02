/**
 * Deprecated compatibility endpoint for the codex-sdk harness.
 *
 * Codex models are discovered at runtime by the daemon from the machine's own
 * Codex CLI catalog, so there is no server-curated Codex list and this query
 * returns an empty list. It only exists so daemons released before runtime
 * discovery keep working: those daemons still query it and treat its answer as
 * authoritative, so the Codex catalog may only be retired once the daemons
 * that must keep operating have been upgraded. New daemons never call it.
 */
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { query } from '../_generated/server';
import { requireSession } from '../auth/session';

export const listModels = query({
  args: { ...SessionIdArg },
  handler: async (ctx, args) => {
    await requireSession(ctx, args.sessionId);
    const models: string[] = [];
    return models;
  },
});
