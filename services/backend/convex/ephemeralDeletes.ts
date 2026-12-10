/**
 * Ephemeral chatroom deletes (`api.ephemeralDeletes.*`) — slice 5.
 *
 * The fleet daemon claims one requested delete for its owner and host on each
 * poll. Everything else about the delete lives on the setup row and in
 * `chatrooms.writeEphemeralDeleteAcknowledged` / `writeEphemeralDeleteFailed`.
 *
 * The backend never calls the host. The host pulls.
 */

import { v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { mutation } from './_generated/server';
import { requireSession } from './auth/session';
import { claimNextEphemeralDelete } from '../src/domain/usecase/chatroom/ephemeral-delete';

/** Claim the owner's oldest requested delete that this host may run. */
export const claimNext = mutation({
  args: {
    ...SessionIdArg,
    hostId: v.string(),
  },
  handler: async (ctx, args) => {
    const auth = await requireSession(ctx, args.sessionId);
    return await claimNextEphemeralDelete(ctx, {
      userId: auth.userId,
      hostId: args.hostId,
      now: Date.now(),
    });
  },
});
