import type { MutationCtx } from '../../../../convex/_generated/server';

/**
 * Allocates the next per-machine action stream position in the caller's
 * mutation. The head is one row per machine; two writes in one mutation get
 * distinct positions, and the daemon applies the stream in `seq` order.
 */
export async function bumpMachineActionSeqHead(
  ctx: MutationCtx,
  machineId: string
): Promise<number> {
  const existing = await ctx.db
    .query('chatroom_machineActionSeqHeads')
    .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
    .first();
  const now = Date.now();
  const seq = (existing?.seq ?? 0) + 1;
  if (existing) {
    await ctx.db.patch('chatroom_machineActionSeqHeads', existing._id, { seq, updatedAt: now });
  } else {
    await ctx.db.insert('chatroom_machineActionSeqHeads', {
      machineId,
      seq,
      updatedAt: now,
    });
  }
  return seq;
}
