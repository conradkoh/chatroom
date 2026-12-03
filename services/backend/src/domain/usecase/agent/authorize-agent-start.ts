import { getLastSentLaunchRequestForRole } from './get-last-sent-launch-request';
import type { RoomOwnerMachineScope } from './room-owner-machine';
import { findTeamSwitchStop } from './team-switch-stop';
import { normalizeWorkingDir } from './workspace-match';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { AgentStartReasonCode, type AgentHarness } from '../../entities/agent';
import { getActiveTeamMemberRoles, getActiveTeamStructure } from '../team/active-team-structure';
import { listActiveWorkspaces } from '../workspace/list-active-workspaces';

export type AuthorizeAgentStartArgs = {
  chatroomId: Id<'chatroom_rooms'>;
  role: string;
  machineId: string;
  configuration?: {
    agentHarness: AgentHarness;
    model?: string | undefined;
    workingDir: string;
  };
  reason?: string | undefined;
  taskId?: Id<'chatroom_tasks'> | undefined;
  /** Room-owner scope already verified by the public endpoint this transaction. */
  scope?: RoomOwnerMachineScope | null | undefined;
};
export type AuthorizeAgentStartReason = 'stopped' | 'disabled' | 'not_configured';
export type AuthorizeAgentStartResult =
  { allowed: true } | { allowed: false; reason: AuthorizeAgentStartReason };

const AUTONOMOUS_WAKE_REASONS: ReadonlySet<string> = new Set([
  AgentStartReasonCode.PLATFORM_PENDING_TASK_WAKE,
  AgentStartReasonCode.PLATFORM_TASK_MONITOR_NUDGE,
  AgentStartReasonCode.PLATFORM_TASK_START_IN_NEW_SESSION,
]);

function sameDir(a: string, b: string): boolean {
  return normalizeWorkingDir(a) === normalizeWorkingDir(b);
}

// fallow-ignore-next-line complexity
export async function authorizeAgentStart(
  ctx: MutationCtx,
  args: AuthorizeAgentStartArgs
): Promise<AuthorizeAgentStartResult> {
  // The owner gate already ran at the public endpoint. Reuse its loaded room to
  // avoid a duplicate read; internal callers resolve the room directly.
  const room = args.scope?.room ?? (await ctx.db.get('chatroom_rooms', args.chatroomId));
  if (!room || room._id !== args.chatroomId) return { allowed: false, reason: 'not_configured' };

  const members = await getActiveTeamMemberRoles(ctx, args.chatroomId);
  if (members && !members.has(args.role.trim().toLowerCase()))
    return { allowed: false, reason: 'not_configured' };

  // A marked team-switch stop blocks every process launch for the room, even a
  // legacy authorize request from a pre-upgrade daemon. The barrier is
  // room-wide: another machine still owing its stop must hold this one too.
  const barrier = await findTeamSwitchStop(ctx, { chatroomId: args.chatroomId });
  if (barrier) return { allowed: false, reason: 'stopped' };

  const active = await getActiveTeamStructure(ctx, args.chatroomId);
  const switched = active?.teamStopWatermarks !== undefined;
  const proposed = args.configuration;

  if (!proposed) {
    // After a switch, a legacy request carries no configuration and cannot be
    // trusted against the new active scope; the upgraded daemon must supply it.
    if (switched) return { allowed: false, reason: 'stopped' };
    const launchRequest = await getLastSentLaunchRequestForRole(ctx, {
      chatroomId: args.chatroomId,
      role: args.role,
    });
    if (!launchRequest || launchRequest.machineId !== args.machineId)
      return { allowed: false, reason: 'not_configured' };
    return { allowed: true };
  }

  const workspaces = await listActiveWorkspaces(ctx, args.chatroomId);

  const workspace = workspaces.find(
    (ws) => ws.machineId === args.machineId && sameDir(ws.workingDir, proposed.workingDir)
  );

  if (workspace) {
    const snapshot = await getLastSentLaunchRequestForRole(ctx, {
      chatroomId: args.chatroomId,
      role: args.role,
      workspaceId: workspace._id,
    });
    if (!snapshot || snapshot.machineId !== args.machineId)
      return { allowed: false, reason: 'not_configured' };
    if (snapshot.agentHarness !== proposed.agentHarness)
      return { allowed: false, reason: 'not_configured' };
    if (snapshot.model.trim() !== (proposed.model ?? '').trim())
      return { allowed: false, reason: 'not_configured' };
    if (!sameDir(snapshot.workingDir, proposed.workingDir))
      return { allowed: false, reason: 'not_configured' };
  } else {
    // Genuinely legacy pre-workspace caller: only its exact unscoped snapshot,
    // identified by machine and path, may authorize the launch.
    if (!active) return { allowed: false, reason: 'not_configured' };
    const role = args.role.trim().toLowerCase();
    const legacyKey = `${args.chatroomId}:${active.teamStructureId}:${role}`;
    const legacy = await ctx.db
      .query('chatroom_agentLastSentLaunchRequests')
      .withIndex('by_requestKey', (q) => q.eq('requestKey', legacyKey))
      .first();
    if (
      !legacy ||
      legacy.workspaceId !== undefined ||
      legacy.machineId !== args.machineId ||
      legacy.agentHarness !== proposed.agentHarness ||
      legacy.model.trim() !== (proposed.model ?? '').trim() ||
      !sameDir(legacy.workingDir, proposed.workingDir)
    )
      return { allowed: false, reason: 'not_configured' };
  }

  if (args.reason && AUTONOMOUS_WAKE_REASONS.has(args.reason) && active) {
    if (!args.taskId) return { allowed: false, reason: 'stopped' };
    const task = await ctx.db.get('chatroom_tasks', args.taskId);
    if (!task || task.chatroomId !== args.chatroomId || task._creationTime <= active.updatedAt)
      return { allowed: false, reason: 'stopped' };
  }

  return { allowed: true };
}
