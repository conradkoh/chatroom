/**
 * Run one backlog item in an existing ephemeral child.
 *
 * A ready child sends at once. A preparing or starting child records a pending
 * marker and sends when its setup becomes ready. The stored marker keeps the
 * send to one per armed run, so a repeat call answers `already-sent`.
 */

import { ConvexError } from 'convex/values';

import { dispatchEphemeralDeliveries } from './dispatch-ephemeral-deliveries';
import { requestEphemeralRun } from './request-ephemeral-run';
import { BACKEND_ERROR_CODES } from '../../../../config/errorCodes';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { requireOwnedEphemeralSetup } from '../chatroom/create-ephemeral-chatroom';
import { resolveEphemeralPhase } from '../chatroom/resolve-ephemeral-phase';

export type RunBacklogItemResult = { status: 'sent' | 'queued' | 'already-sent' };

// fallow-ignore-next-line complexity
export async function runBacklogItemInEphemeralChatroom(
  ctx: MutationCtx,
  input: {
    userId: Id<'users'>;
    chatroomId: Id<'chatroom_rooms'>;
    backlogItemId: Id<'chatroom_backlog'>;
    now: number;
  }
): Promise<RunBacklogItemResult> {
  const { chatroom, setup } = await requireOwnedEphemeralSetup(ctx, input.userId, input.chatroomId);
  if (chatroom.status !== 'active' || setup.deleteState !== undefined) {
    throw new ConvexError({
      code: BACKEND_ERROR_CODES.CONFLICT,
      message: 'The ephemeral chatroom cannot run an item now',
    });
  }
  const phase = await resolveEphemeralPhase(ctx, setup);
  const requested = await requestEphemeralRun(ctx, {
    setup,
    backlogItemId: input.backlogItemId,
    phase,
    now: input.now,
  });
  if (requested.status === 'already-sent') return { status: 'already-sent' };
  if (requested.status === 'rejected') {
    throw new ConvexError({
      code:
        requested.reason === 'item-unavailable'
          ? BACKEND_ERROR_CODES.INVALID_ITEM
          : BACKEND_ERROR_CODES.CONFLICT,
      message: 'The ephemeral chatroom cannot run this item',
    });
  }
  if (phase !== 'ready') return { status: 'queued' };
  const dispatched = await dispatchEphemeralDeliveries(ctx, { chatroomId: input.chatroomId });
  return { status: dispatched.run.status === 'dispatched' ? 'sent' : 'queued' };
}
