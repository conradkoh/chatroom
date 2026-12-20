/**
 * Arm the pending message wake for one setup-period message.
 *
 * A user message stored while the child is `preparing`, `starting` or `failed`
 * has no agent to wake yet: the child has no workspace, so the scheduled wake
 * finds no target. This helper records the pending wake once on the setup row.
 * The ready transition settles it. A message on a `ready` child needs no
 * marker because the normal wake runs at once.
 */

import type { Doc } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { normalizeChatroomType } from '../../entities/chatroom';
import { getEphemeralSetup } from '../chatroom/ephemeral-eligibility';
import { resolveEphemeralPhase } from '../chatroom/resolve-ephemeral-phase';

/** Set the pending message-wake marker once for a non-ready ephemeral child. */
// fallow-ignore-next-line complexity
export async function markEphemeralMessageWake(
  ctx: MutationCtx,
  input: { chatroom: Doc<'chatroom_rooms'>; now: number }
): Promise<void> {
  if (normalizeChatroomType(input.chatroom.type) !== 'ephemeral') return;
  const setup = await getEphemeralSetup(ctx, input.chatroom._id);
  if (setup === null || setup.messageWakeRequestedAt !== undefined) return;
  const phase = await resolveEphemeralPhase(ctx, setup);
  if (phase !== 'preparing' && phase !== 'starting' && phase !== 'failed') return;
  await ctx.db.patch('chatroom_ephemeralSetups', setup._id, {
    messageWakeRequestedAt: input.now,
    updatedAt: input.now,
  });
}
