/**
 * Role placement readers.
 *
 * `chatroom_agentRolePlacements` is the routing authority. During the P2
 * dual-read window, readers fall back to the legacy launch request on a miss
 * and never write: Convex queries are read-only, and a lazy write on read would
 * re-emit the machine feed and race with a concurrent start or save.
 */

import { getLastSentLaunchRequestForRole } from './get-last-sent-launch-request';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import type { AgentHarness } from '../../entities/agent';

type DbCtx = QueryCtx | MutationCtx;
type RolePlacement = Doc<'chatroom_agentRolePlacements'>;

/** Routing fields shared by a placement row and the legacy launch-request fallback. */
export interface RolePlacementView {
  chatroomId: Id<'chatroom_rooms'>;
  role: string;
  machineId: string;
  workspaceId?: Id<'chatroom_workspaces'>;
  agentHarness: AgentHarness;
  model: string;
  workingDir: string;
  source: 'placement' | 'legacy';
}

/** Reads the placement for one (chatroom, role); null when absent. Normalizes the role. */
export async function getRolePlacement(
  ctx: DbCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; role: string }
): Promise<RolePlacement | null> {
  const role = args.role.trim().toLowerCase();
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
 * Dual-read routing lookup: placement first, legacy launch request on a miss.
 * Never writes. A placement exists for converted chatrooms; an unconverted
 * chatroom keeps its existing launch-request lookup and converts on its next write.
 */
export async function getRolePlacementOrLegacy(
  ctx: DbCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; role: string }
): Promise<RolePlacementView | null> {
  const placement = await getRolePlacement(ctx, args);
  if (placement) return toRolePlacementView(placement);
  return await legacyRolePlacementView(ctx, args);
}

async function legacyRolePlacementView(
  ctx: DbCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; role: string }
): Promise<RolePlacementView | null> {
  const launchRequest = await getLastSentLaunchRequestForRole(ctx, {
    chatroomId: args.chatroomId,
    role: args.role,
  });
  if (!launchRequest || launchRequest.agentType !== 'remote') return null;
  return {
    chatroomId: launchRequest.chatroomId,
    role: launchRequest.role,
    machineId: launchRequest.machineId,
    ...(launchRequest.workspaceId === undefined ? {} : { workspaceId: launchRequest.workspaceId }),
    agentHarness: launchRequest.agentHarness,
    model: launchRequest.model,
    workingDir: launchRequest.workingDir,
    source: 'legacy',
  };
}
