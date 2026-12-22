/**
 * Centralized dependency factory for promoteNextTask.
 *
 * Wires the standard Convex mutation context into the PromoteNextTaskDeps
 * interface. All callers should use this factory instead of duplicating
 * the dep wiring inline.
 */

import type { PromoteNextTaskDeps } from '../../src/domain/usecase/task/promote-next-task';
import { promoteQueuedMessage } from '../../src/domain/usecase/task/promote-queued-message';
import type { MutationCtx } from '../_generated/server';

/**
 * Creates PromoteNextTaskDeps wired to the given Convex mutation context.
 *
 * The daemon owns the active-task guard: it requests promotion only when its
 * durable task store holds no active task in the room.
 */
export function makePromoteNextTaskDeps(ctx: MutationCtx): PromoteNextTaskDeps {
  return {
    getOldestQueuedMessage: async (chatroomId) => {
      return await ctx.db
        .query('chatroom_messageQueue')
        .withIndex('by_chatroom_queue', (q) => q.eq('chatroomId', chatroomId))
        .order('asc')
        .first();
    },
    promoteQueuedMessage: (queuedMessageId) => promoteQueuedMessage(ctx, queuedMessageId),
  };
}
