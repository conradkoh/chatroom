/**
 * Find Superseding Plan
 *
 * The advisory "superseded by" lookup shared by `plans.get` and `documents.get`:
 * at most 50 later plans from the same sender are scanned, so the link costs no
 * index and no full scan. A successor is a later plan by the same role that names
 * the row in `supersedesPlanId`.
 */

import type { Doc } from '../../../../convex/_generated/dataModel';
import type { QueryCtx } from '../../../../convex/_generated/server';

/** Bound on the advisory successor scan; no new index. */
const SUPERSEDED_BY_SCAN_LIMIT = 50;

export async function findSupersedingPlan(
  ctx: QueryCtx,
  row: Doc<'chatroom_messages'>
): Promise<Doc<'chatroom_messages'> | null> {
  const laterPlans = await ctx.db
    .query('chatroom_messages')
    .withIndex('by_chatroom_senderRole_type_createdAt', (q) =>
      q
        .eq('chatroomId', row.chatroomId)
        .eq('senderRole', row.senderRole)
        .eq('type', 'plan')
        .gt('_creationTime', row._creationTime)
    )
    .take(SUPERSEDED_BY_SCAN_LIMIT);
  return laterPlans.find((candidate) => candidate.supersedesPlanId === row._id) ?? null;
}
