/**
 * Bounded read of one chatroom's role-status projection rows.
 *
 * Two consumers share this reader: the reviewed favourites apply preflight and
 * the agent model preset apply preflight. Both decide whether a conditional
 * restart would have to wait for an outstanding team-switch stop.
 *
 * The reader is mutation-only in practice: the plan queries deliberately do not
 * call it, so a heartbeat patch does not re-run a preview subscription.
 */

import { AGENT_OPERATION_BUDGET, takeWithinLimit } from './agent-operation-limits';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';

export async function readChatroomStatusRows(
  ctx: QueryCtx | MutationCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<Doc<'chatroom_agentRoleStatusReadModel'>[]> {
  return takeWithinLimit(
    ctx.db
      .query('chatroom_agentRoleStatusReadModel')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId)),
    AGENT_OPERATION_BUDGET.statusRows,
    'status row'
  );
}
