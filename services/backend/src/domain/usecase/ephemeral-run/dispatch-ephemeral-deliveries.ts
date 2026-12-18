/**
 * Settle every pending delivery on one child in one transaction.
 *
 * The first message settles before the run, so the user-authored message is the
 * child's first user message. Each delivery owns its marker, so a skipped first
 * message never blocks the run and a skipped run never blocks the first message.
 */

import {
  dispatchEphemeralFirstMessage,
  type DispatchEphemeralFirstMessageResult,
} from './dispatch-ephemeral-first-message';
import { dispatchEphemeralRun, type DispatchEphemeralRunResult } from './dispatch-ephemeral-run';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';

export interface DispatchEphemeralDeliveriesResult {
  firstMessage: DispatchEphemeralFirstMessageResult;
  run: DispatchEphemeralRunResult;
}

export async function dispatchEphemeralDeliveries(
  ctx: MutationCtx,
  input: { chatroomId: Id<'chatroom_rooms'> }
): Promise<DispatchEphemeralDeliveriesResult> {
  const firstMessage = await dispatchEphemeralFirstMessage(ctx, input);
  const run = await dispatchEphemeralRun(ctx, input);
  return { firstMessage, run };
}
