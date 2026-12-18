/**
 * Ephemeral delivery dispatch (`internal.ephemeralRuns.dispatch`).
 *
 * Two real callers schedule it: the ready transition and the sweep rescue. It
 * settles a pending first message, then a pending run. A repeat call is safe
 * because each pending marker serves as the exactly-once guard.
 */

import { v } from 'convex/values';

import { internalMutation } from './_generated/server';
import { dispatchEphemeralDeliveries } from '../src/domain/usecase/ephemeral-run/dispatch-ephemeral-deliveries';

export const dispatch = internalMutation({
  args: { chatroomId: v.id('chatroom_rooms') },
  handler: async (ctx, args) => await dispatchEphemeralDeliveries(ctx, args),
});
