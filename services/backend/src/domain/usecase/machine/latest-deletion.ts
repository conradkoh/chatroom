/**
 * Machine deletion lookup shared by the delete use case, the register guard, the
 * mirror insert guard and the credential mint guard. One query shape, so the
 * paths cannot disagree.
 */

import type { Doc } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';

/** Latest tombstone for a machine, if any. */
export async function latestMachineDeletion(
  ctx: QueryCtx | MutationCtx,
  machineId: string
): Promise<Doc<'chatroom_machineDeletions'> | null> {
  return ctx.db
    .query('chatroom_machineDeletions')
    .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
    .order('desc')
    .first();
}
