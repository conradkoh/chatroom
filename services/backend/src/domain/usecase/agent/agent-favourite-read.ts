/** The single reader for a role's top-ranked machine favourite. */

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { buildMachineFavoriteScopeKey } from '../../../../convex/utils/machineFavoriteScopeKey';

type DbCtx = QueryCtx | MutationCtx;

/** Harness and model vocabulary come from the stored favourite schema. */
export type TopFavourite = Doc<'chatroom_machineConfigFavorites'>['favorites'][number];

export async function readTopFavouriteForRole(
  ctx: DbCtx,
  input: { userId: Id<'users'>; machineId: string; teamId: string; role: string }
): Promise<TopFavourite | null> {
  const record = await ctx.db
    .query('chatroom_machineConfigFavorites')
    .withIndex('by_user_machine_teamRole', (q) =>
      q
        .eq('userId', input.userId)
        .eq('machineId', input.machineId)
        .eq('teamRoleKey', buildMachineFavoriteScopeKey(input.teamId, input.role))
    )
    .first();
  const top = record?.favorites[0];
  return top ? { agentHarness: top.agentHarness, model: top.model } : null;
}
