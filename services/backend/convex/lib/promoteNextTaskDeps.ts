/**
 * Centralized dependency factory for promoteNextTask.
 *
 * Wires the standard Convex mutation context into the PromoteNextTaskDeps
 * interface. All callers should use this factory instead of duplicating
 * the dep wiring inline.
 */

import type { PromoteNextTaskDeps } from '../../src/domain/usecase/task/promote-next-task';
import { promoteQueuedMessage } from '../../src/domain/usecase/task/promote-queued-message';
import { hasActiveTaskFromSource } from '../../src/domain/usecase/task/task-counts';
import type { MutationCtx } from '../_generated/server';

/**
 * Creates PromoteNextTaskDeps wired to the given Convex mutation context.
 *
 * The shared usecase guards the room: `canPromote` reads the room-wide active
 * task record from `chatroom_tasks`. The daemon pre-checks its own durable
 * store before it calls the ingress mutation, but that check covers only its
 * machine, so the Convex guard stays authoritative for the room.
 */
export function makePromoteNextTaskDeps(ctx: MutationCtx): PromoteNextTaskDeps {
  return {
    canPromote: async (chatroomId) => !(await hasActiveTaskFromSource(ctx, chatroomId)),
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
