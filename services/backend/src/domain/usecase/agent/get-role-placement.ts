/**
 * Role placement readers.
 *
 * `chatroom_agentRolePlacements` is the sole routing authority. The P2
 * dual-read fallback to `chatroom_agentLastSentLaunchRequests` was removed in
 * P7, so routing readers never read the legacy launch request.
 */

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import type { AgentHarness } from '../../entities/agent';

type DbCtx = QueryCtx | MutationCtx;
type RolePlacement = Doc<'chatroom_agentRolePlacements'>;

/** Routing fields of one placement row. */
export interface RolePlacementView {
  chatroomId: Id<'chatroom_rooms'>;
  role: string;
  machineId: string;
  workspaceId?: Id<'chatroom_workspaces'>;
  agentHarness: AgentHarness;
  model: string;
  workingDir: string;
  source: 'placement';
}

/** Normalizes one role key for every placement lookup and key comparison. */
export function normalizePlacementRole(role: string): string {
  return role.trim().toLowerCase();
}

/** Reads the placement for one (chatroom, role); null when absent. Normalizes the role. */
export async function getRolePlacement(
  ctx: DbCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; role: string }
): Promise<RolePlacement | null> {
  const role = normalizePlacementRole(args.role);
  return await ctx.db
    .query('chatroom_agentRolePlacements')
    .withIndex('by_chatroom_role', (q) => q.eq('chatroomId', args.chatroomId).eq('role', role))
    .first();
}

export async function listRolePlacementsForMachine(
  ctx: DbCtx,
  args: { machineId: string }
): Promise<RolePlacement[]> {
  return await ctx.db
    .query('chatroom_agentRolePlacements')
    .withIndex('by_machineId', (q) => q.eq('machineId', args.machineId))
    .collect();
}

export async function listRolePlacementsForChatroom(
  ctx: DbCtx,
  args: { chatroomId: Id<'chatroom_rooms'> }
): Promise<RolePlacement[]> {
  return await ctx.db
    .query('chatroom_agentRolePlacements')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId))
    .collect();
}

/** Projects a placement row to the routing view. */
export function toRolePlacementView(placement: RolePlacement): RolePlacementView {
  return {
    chatroomId: placement.chatroomId,
    role: placement.role,
    machineId: placement.machineId,
    ...(placement.workspaceId === undefined ? {} : { workspaceId: placement.workspaceId }),
    agentHarness: placement.agentHarness,
    model: placement.model,
    workingDir: placement.workingDir,
    source: 'placement',
  };
}

/**
 * Routing lookup for one (chatroom, role): the placement view, else null.
 * Never writes and never reads the legacy launch request.
 */
export async function resolveRolePlacement(
  ctx: DbCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; role: string }
): Promise<RolePlacementView | null> {
  const placement = await getRolePlacement(ctx, args);
  return placement ? toRolePlacementView(placement) : null;
}
