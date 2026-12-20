/**
 * Settle every pending delivery on one child in one transaction.
 *
 * The first message settles before the run, so the user-authored message is the
 * child's first user message. The message wake settles last: its message is
 * already stored in the timeline. Each delivery owns its marker, so a skipped
 * first message never blocks the run and a skipped run never blocks the wake.
 */

import {
  dispatchEphemeralFirstMessage,
  type DispatchEphemeralFirstMessageResult,
} from './dispatch-ephemeral-first-message';
import {
  dispatchEphemeralMessageWake,
  type DispatchEphemeralMessageWakeResult,
} from './dispatch-ephemeral-message-wake';
import { dispatchEphemeralRun, type DispatchEphemeralRunResult } from './dispatch-ephemeral-run';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';

export interface DispatchEphemeralDeliveriesResult {
  firstMessage: DispatchEphemeralFirstMessageResult;
  run: DispatchEphemeralRunResult;
  messageWake: DispatchEphemeralMessageWakeResult;
}

export async function dispatchEphemeralDeliveries(
  ctx: MutationCtx,
  input: { chatroomId: Id<'chatroom_rooms'> }
): Promise<DispatchEphemeralDeliveriesResult> {
  const firstMessage = await dispatchEphemeralFirstMessage(ctx, input);
  const run = await dispatchEphemeralRun(ctx, input);
  const messageWake = await dispatchEphemeralMessageWake(ctx, input);
  return { firstMessage, run, messageWake };
}
