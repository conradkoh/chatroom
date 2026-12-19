import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { QueryCtx } from '../../../../convex/_generated/server';
import {
  getRolePlacementOrLegacy,
  listRolePlacementsForMachine,
  toRolePlacementView,
  type RolePlacementView,
} from '../agent/get-role-placement';
import { getActiveTeamStructure } from '../team/active-team-structure';

type ActiveTaskStatus = 'pending' | 'acknowledged' | 'in_progress';
type LaunchRequest = Doc<'chatroom_agentLastSentLaunchRequests'>;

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

async function isActiveRemoteRequest(ctx: QueryCtx, request: LaunchRequest): Promise<boolean> {
  if (request.agentType !== 'remote') return false;
  const structure = await getActiveTeamStructure(ctx, request.chatroomId);
  return structure?.teamStructureId === request.teamStructureId;
}

function keepNewestRequest(latest: Map<string, LaunchRequest>, request: LaunchRequest): void {
  const key = `${request.chatroomId}:${request.role.toLowerCase()}`;
  const current = latest.get(key);
  if (!current || request.requestedAt > current.requestedAt) latest.set(key, request);
}

/** Existing lookup for unconverted chatrooms: newest remote request per (chatroom, role) on this machine. */
async function listCurrentRemoteRequests(
  ctx: QueryCtx,
  machineId: string
): Promise<readonly LaunchRequest[]> {
  const requests = await ctx.db
    .query('chatroom_agentLastSentLaunchRequests')
    .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
    .collect();
  const latest = new Map<string, LaunchRequest>();
  for (const request of requests) {
    if (await isActiveRemoteRequest(ctx, request)) keepNewestRequest(latest, request);
  }
  return [...latest.values()];
}

function matchesRoleTargetFilters(
  request: LaunchRequest,
  args: MachineRoleTargetsArgs,
  roleFilter: string | undefined
): boolean {
  const chatroomMatches = args.chatroomId === undefined || request.chatroomId === args.chatroomId;
  const roleMatches = roleFilter === undefined || request.role.trim().toLowerCase() === roleFilter;
  return chatroomMatches && roleMatches;
}

async function resolveLegacyTarget(
  ctx: QueryCtx,
  request: LaunchRequest,
  machineId: string
): Promise<RolePlacementView | null> {
  const target = await getRolePlacementOrLegacy(ctx, {
    chatroomId: request.chatroomId,
    role: request.role,
  });
  if (target?.source !== 'legacy') return null;
  if (target.machineId !== machineId) return null;
  return target;
}

/**
 * Legacy candidates on this machine whose (chatroom, role) has no placement.
 * The placement always wins; the fallback reads the legacy launch request
 * through `getRolePlacementOrLegacy` and writes nothing.
 */
async function listLegacyTargets(
  ctx: QueryCtx,
  args: MachineRoleTargetsArgs
): Promise<RolePlacementView[]> {
  const roleFilter = args.role?.trim().toLowerCase();
  const requests = await listCurrentRemoteRequests(ctx, args.machineId);
  const targets: RolePlacementView[] = [];
  for (const request of requests) {
    if (!matchesRoleTargetFilters(request, args, roleFilter)) continue;
    const target = await resolveLegacyTarget(ctx, request, args.machineId);
    if (target) targets.push(target);
  }
  return targets;
}

/**
 * Placement-derived routing targets for a machine, with the legacy launch
 * request merged in for unconverted (chatroom, role) keys only.
 */
export async function listMachineRoleTargets(
  ctx: QueryCtx,
  args: MachineRoleTargetsArgs
): Promise<RolePlacementView[]> {
  const roleFilter = args.role?.trim().toLowerCase();
  const placements = await listRolePlacementsForMachine(ctx, { machineId: args.machineId });
  const placementTargets = placements
    .filter((placement) => matchesPlacementFilters(placement, args, roleFilter))
    .map(toRolePlacementView);
  return [...placementTargets, ...(await listLegacyTargets(ctx, args))];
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
