/**
 * Ephemeral run dispatch (`internal.ephemeralRuns.dispatch`).
 *
 * Two real callers schedule it: the ready transition and the sweep rescue. A
 * repeat call is safe because the pending marker serves as the exactly-once
 * guard, so a repeated `complete` or a duplicate schedule sends nothing.
 */

import { v } from 'convex/values';

import { internalMutation } from './_generated/server';
import { dispatchEphemeralRun } from '../src/domain/usecase/ephemeral-run/dispatch-ephemeral-run';

export const dispatch = internalMutation({
  args: { chatroomId: v.id('chatroom_rooms') },
  handler: async (ctx, args) => await dispatchEphemeralRun(ctx, args),
});
