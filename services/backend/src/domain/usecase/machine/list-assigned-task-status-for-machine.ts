import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { QueryCtx } from '../../../../convex/_generated/server';
import {
  listRolePlacementsForMachine,
  toRolePlacementView,
  type RolePlacementView,
} from '../agent/get-role-placement';

type ActiveTaskStatus = 'pending' | 'acknowledged' | 'in_progress';

type TaskStatusView = {
  taskId: Id<'chatroom_tasks'>;
  chatroomId: Id<'chatroom_rooms'>;
  status: ActiveTaskStatus;
  assignedTo?: string;
  updatedAt: number;
  createdAt: number;
  agentConfig: { role: string; machineId: string };
  requestsNativeColdSession?: boolean;
};

/** Machine-scoped routing target query and optional chatroom/role filters. */
export interface MachineRoleTargetsArgs {
  machineId: string;
  chatroomId?: Id<'chatroom_rooms'> | undefined;
  role?: string | undefined;
}

function matchesPlacementFilters(
  placement: Doc<'chatroom_agentRolePlacements'>,
  args: MachineRoleTargetsArgs,
  roleFilter: string | undefined
): boolean {
  const chatroomMatches = args.chatroomId === undefined || placement.chatroomId === args.chatroomId;
  const roleMatches = roleFilter === undefined || placement.role === roleFilter;
  return chatroomMatches && roleMatches;
}

/** Placement-derived routing targets for a machine, with optional chatroom and role filters. */
export async function listMachineRoleTargets(
  ctx: QueryCtx,
  args: MachineRoleTargetsArgs
): Promise<RolePlacementView[]> {
  const roleFilter = args.role?.trim().toLowerCase();
  const placements = await listRolePlacementsForMachine(ctx, { machineId: args.machineId });
  return placements
    .filter((placement) => matchesPlacementFilters(placement, args, roleFilter))
    .map(toRolePlacementView);
}

async function listTasksForPlacement(
  ctx: QueryCtx,
  placement: RolePlacementView,
  machineId: string
): Promise<TaskStatusView[]> {
  // Read the slim projection so this query never loads chatroom_tasks.content.
  const headers = await ctx.db
    .query('chatroom_activeTaskHeaders')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', placement.chatroomId))
    .collect();
  const role = placement.role.toLowerCase();

  return headers
    .filter((header) => header.assignedTo.toLowerCase() === role)
    .map((header) => ({
      taskId: header.taskId,
      chatroomId: header.chatroomId,
      status: header.status,
      assignedTo: header.assignedTo,
      updatedAt: header.updatedAt,
      createdAt: header.createdAt,
      agentConfig: { role: placement.role, machineId },
      ...(header.startInNewSession === undefined
        ? {}
        : { requestsNativeColdSession: header.startInNewSession }),
    }));
}

/**
 * Returns authoritative deliverable task status for roles routed to a machine.
 * Task content and inbox lifecycle are intentionally excluded: this is a
 * read-only status feed used to rehydrate the daemon's local model.
 */
export async function listAssignedTaskStatusForMachine(
  ctx: QueryCtx,
  args: MachineRoleTargetsArgs
): Promise<TaskStatusView[]> {
  const targets = await listMachineRoleTargets(ctx, args);
  const groups = await Promise.all(
    targets.map((target) => listTasksForPlacement(ctx, target, args.machineId))
  );
  return groups.flat().sort((a, b) => a.createdAt - b.createdAt);
}
