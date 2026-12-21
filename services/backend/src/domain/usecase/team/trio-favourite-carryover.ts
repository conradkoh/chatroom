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

import type { BuiltinTeamRole } from '@workspace/shared/domain/agent-role';

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import {
  buildMachineFavoriteScopeKey,
  normalizeMachineFavoriteScopeKey,
} from '../../../../convex/utils/machineFavoriteScopeKey';
import { AGENT_OPERATION_BUDGET, takeWithinLimit } from '../agent/agent-operation-limits';

/** One Trio role and the Trio v2 role that inherits its favourites. */
interface TrioFavouriteRoleMapping {
  from: BuiltinTeamRole<'trio'>;
  to: BuiltinTeamRole<'trio-v2'>;
}

/** Every Trio role that maps to a Trio v2 role. */
export const TRIO_TO_TRIO_V2_FAVOURITE_ROLE_MAP = [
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
] as const satisfies readonly TrioFavouriteRoleMapping[];

type FavouriteRow = Doc<'chatroom_machineConfigFavorites'>;
export type FavouriteEntry = FavouriteRow['favorites'][number];

export type TrioFavouriteCarryoverWrite =
  | { kind: 'patch'; rowId: Id<'chatroom_machineConfigFavorites'>; favorites: FavouriteEntry[] }
  | { kind: 'insert'; machineId: string; teamRoleKey: string; favorites: FavouriteEntry[] };

const ROLE_SCOPES = TRIO_TO_TRIO_V2_FAVOURITE_ROLE_MAP.map((mapping) => ({
  sourceKey: buildMachineFavoriteScopeKey('trio', mapping.from),
  targetKey: buildMachineFavoriteScopeKey('trio-v2', mapping.to),
}));

interface ScopePlanInput {
  machineId: string;
  canonical: ReadonlyMap<string, FavouriteRow>;
  legacy: ReadonlyMap<string, FavouriteRow>;
  sourceKey: string;
  targetKey: string;
}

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
  const writes: TrioFavouriteCarryoverWrite[] = [];
  for (const [machineId, machineRows] of groupByMachine(rows)) {
    writes.push(...planMachineWrites(machineId, machineRows));
  }
  return writes;
}

function groupByMachine(rows: readonly FavouriteRow[]): Map<string, FavouriteRow[]> {
  const byMachine = new Map<string, FavouriteRow[]>();
  for (const row of rows) {
    const list = byMachine.get(row.machineId);
    if (list) list.push(row);
    else byMachine.set(row.machineId, [row]);
  }
  return byMachine;
}

/** The first canonical `team_*` row per scope key on one machine. */
function canonicalScopes(machineRows: readonly FavouriteRow[]): Map<string, FavouriteRow> {
  const canonical = new Map<string, FavouriteRow>();
  for (const row of machineRows) {
    if (!row.teamRoleKey.startsWith('team_')) continue;
    if (!canonical.has(row.teamRoleKey)) canonical.set(row.teamRoleKey, row);
  }
  return canonical;
}

function planMachineWrites(
  machineId: string,
  machineRows: readonly FavouriteRow[]
): TrioFavouriteCarryoverWrite[] {
  const canonical = canonicalScopes(machineRows);
  const legacy = legacySourcesByScope(machineRows);
  const writes: TrioFavouriteCarryoverWrite[] = [];
  for (const { sourceKey, targetKey } of ROLE_SCOPES) {
    const write = planScopeWrite({ machineId, canonical, legacy, sourceKey, targetKey });
    if (write) writes.push(write);
  }
  return writes;
}

function planScopeWrite(input: ScopePlanInput): TrioFavouriteCarryoverWrite | undefined {
  // A canonical source wins; otherwise the newest legacy row for the scope.
  const source = input.canonical.get(input.sourceKey) ?? input.legacy.get(input.sourceKey);
  if (!hasFavorites(source)) return undefined;
  const target = input.canonical.get(input.targetKey);
  if (hasFavorites(target)) return undefined;
  return buildWrite(input, target, source.favorites);
}

function hasFavorites(row: FavouriteRow | undefined): row is FavouriteRow {
  return row !== undefined && row.favorites.length > 0;
}

/** The newest legacy `chatroom_*` row per normalized scope key on one machine. */
function legacySourcesByScope(machineRows: readonly FavouriteRow[]): Map<string, FavouriteRow> {
  const newest = new Map<string, FavouriteRow>();
  const legacyRows = machineRows
    .filter((row) => row.teamRoleKey.startsWith('chatroom_'))
    .sort((left, right) => right.updatedAt - left.updatedAt);
  for (const row of legacyRows) {
    const scopeKey = normalizeMachineFavoriteScopeKey(row.teamRoleKey);
    if (!newest.has(scopeKey)) newest.set(scopeKey, row);
  }
  return newest;
}

function buildWrite(
  input: ScopePlanInput,
  target: FavouriteRow | undefined,
  sourceFavorites: readonly FavouriteEntry[]
): TrioFavouriteCarryoverWrite {
  const favorites = sourceFavorites.map(({ agentHarness, model }) => ({ agentHarness, model }));
  return target
    ? { kind: 'patch', rowId: target._id, favorites }
    : { kind: 'insert', machineId: input.machineId, teamRoleKey: input.targetKey, favorites };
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
