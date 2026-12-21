/**
 * Trio to Trio v2 favourite carry-over.
 *
 * Copies the owner's mapped Trio favourite lists into empty Trio v2 scopes on
 * every machine they own. The copy is additive and repeat-safe:
 *   - a canonical Trio source row wins over a legacy `chatroom_*` row for the
 *     same scope; the newest legacy row is the fallback;
 *   - a non-empty canonical Trio v2 target is never overwritten;
 *   - source rows are read only, never patched or deleted;
 *   - only canonical `team_trio-v2#role_*` rows are written.
 *
 * The plan is read-only and bounded. When the owner has more favourite rows
 * than the switch budget, the plan throws `AGENT_OPERATION_LIMIT` before any
 * write, so the switch transaction rolls back with nothing changed.
 */

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import {
  buildMachineFavoriteScopeKey,
  normalizeMachineFavoriteScopeKey,
} from '../../../../convex/utils/machineFavoriteScopeKey';
import { AGENT_OPERATION_BUDGET, takeWithinLimit } from '../agent/agent-operation-limits';

/** Every Trio role that maps to a Trio v2 role. */
export const TRIO_TO_TRIO_V2_FAVOURITE_ROLE_MAP: readonly { from: string; to: string }[] = [
  { from: 'coordinator', to: 'coordinator' },
  { from: 'builder', to: 'prime' },
  { from: 'specifier', to: 'refine' },
  { from: 'architect', to: 'architect' },
  { from: 'prompt-engineer', to: 'prompt-engineer' },
  { from: 'product-manager', to: 'product-manager' },
  { from: 'researcher', to: 'researcher' },
  { from: 'triage', to: 'triage' },
  { from: 'reviewer', to: 'reviewer' },
  { from: 'uiux-engineer', to: 'uiux-engineer' },
];

type FavouriteRow = Doc<'chatroom_machineConfigFavorites'>;
export type FavouriteEntry = FavouriteRow['favorites'][number];

export type TrioFavouriteCarryoverWrite =
  | { kind: 'patch'; rowId: Id<'chatroom_machineConfigFavorites'>; favorites: FavouriteEntry[] }
  | { kind: 'insert'; machineId: string; teamRoleKey: string; favorites: FavouriteEntry[] };

const ROLE_SCOPES = TRIO_TO_TRIO_V2_FAVOURITE_ROLE_MAP.map((mapping) => ({
  sourceKey: buildMachineFavoriteScopeKey('trio', mapping.from),
  targetKey: buildMachineFavoriteScopeKey('trio-v2', mapping.to),
}));

/**
 * Read-only plan. Throws AGENT_OPERATION_LIMIT before any write when the owner
 * has more favourite rows than the switch budget.
 */
export async function planTrioFavouriteCarryover(
  ctx: QueryCtx,
  ownerId: Id<'users'>
): Promise<TrioFavouriteCarryoverWrite[]> {
  const rows = await takeWithinLimit(
    ctx.db
      .query('chatroom_machineConfigFavorites')
      .withIndex('by_user_machine_teamRole', (q) => q.eq('userId', ownerId)),
    AGENT_OPERATION_BUDGET.favouriteRows,
    'machine config favourite'
  );
  const byMachine = new Map<string, FavouriteRow[]>();
  for (const row of rows) {
    const list = byMachine.get(row.machineId);
    if (list) list.push(row);
    else byMachine.set(row.machineId, [row]);
  }
  const writes: TrioFavouriteCarryoverWrite[] = [];
  for (const [machineId, machineRows] of byMachine) {
    const canonical = new Map<string, FavouriteRow>();
    for (const row of machineRows) {
      if (row.teamRoleKey.startsWith('team_') && !canonical.has(row.teamRoleKey)) {
        canonical.set(row.teamRoleKey, row);
      }
    }
    for (const { sourceKey, targetKey } of ROLE_SCOPES) {
      const source = canonical.get(sourceKey) ?? newestLegacySource(machineRows, sourceKey);
      if (!source || source.favorites.length === 0) continue;
      const target = canonical.get(targetKey);
      if (target && target.favorites.length > 0) continue;
      const favorites = source.favorites.map(({ agentHarness, model }) => ({
        agentHarness,
        model,
      }));
      writes.push(
        target
          ? { kind: 'patch', rowId: target._id, favorites }
          : { kind: 'insert', machineId, teamRoleKey: targetKey, favorites }
      );
    }
  }
  return writes;
}

function newestLegacySource(
  machineRows: readonly FavouriteRow[],
  sourceKey: string
): FavouriteRow | undefined {
  let best: FavouriteRow | undefined;
  for (const row of machineRows) {
    if (!row.teamRoleKey.startsWith('chatroom_')) continue;
    if (normalizeMachineFavoriteScopeKey(row.teamRoleKey) !== sourceKey) continue;
    if (!best || row.updatedAt > best.updatedAt) best = row;
  }
  return best;
}

export async function applyTrioFavouriteCarryover(
  ctx: MutationCtx,
  ownerId: Id<'users'>,
  writes: readonly TrioFavouriteCarryoverWrite[],
  now: number
): Promise<void> {
  for (const write of writes) {
    if (write.kind === 'patch') {
      await ctx.db.patch('chatroom_machineConfigFavorites', write.rowId, {
        favorites: write.favorites,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert('chatroom_machineConfigFavorites', {
        userId: ownerId,
        machineId: write.machineId,
        teamRoleKey: write.teamRoleKey,
        favorites: write.favorites,
        updatedAt: now,
      });
    }
  }
}
