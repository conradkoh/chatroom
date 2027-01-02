/**
 * Machine projection rows — the status, liveness, capability and host power read models.
 *
 * Both the delete transaction and the e2e seeder remove them by machine id. One
 * helper keeps the table list and the read shape identical on both paths.
 */

import type { MutationCtx } from '../../../../convex/_generated/server';

/** Projection tables keyed by `machineId`. Stable identity lives in `chatroom_machines`. */
const MACHINE_PROJECTION_TABLES = [
  'chatroom_machineStatus',
  'chatroom_machineLiveness',
  'chatroom_machineCapabilities',
  'chatroom_machineHostPower',
] as const;

/** Delete the machine's projection rows, if any. Idempotent. */
export async function deleteMachineProjectionRows(
  ctx: MutationCtx,
  machineId: string
): Promise<void> {
  for (const table of MACHINE_PROJECTION_TABLES) {
    const row = await ctx.db
      .query(table)
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .first();
    if (row) await ctx.db.delete(table, row._id);
  }
}
