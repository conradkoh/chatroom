import { AGENT_OPERATION_BUDGET } from './agent-operation-limits';
import { getLastSentLaunchRequestForRole } from './get-last-sent-launch-request';
import type { RoomOwnerMachineScope } from './room-owner-machine';
import { findTeamSwitchStop } from './team-switch-stop';
import { normalizeWorkingDir } from './workspace-match';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { AgentStartReasonCode, type AgentHarness } from '../../entities/agent';
import { resolveActiveTeam } from '../team/active-team-structure';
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

  // One assignment resolution supplies both the token and the normalized remote
  // role set, so this path does not re-read or re-spell the fallback.
  const resolvedTeam = await resolveActiveTeam(ctx, args.chatroomId);
  const active = resolvedTeam?.active ?? null;
  const members = resolvedTeam
    ? new Set(
        resolvedTeam.structure.roles
          .filter(({ role }) => role.trim().toLowerCase() !== 'user')
          .map(({ role }) => role.trim().toLowerCase())
      )
    : null;
  if (members && members.size > 0 && !members.has(args.role.trim().toLowerCase()))
    return { allowed: false, reason: 'not_configured' };

  // A marked team-switch stop blocks every process launch for the room, even a
  // legacy authorize request from a pre-upgrade daemon. The barrier is
  // room-wide: another machine still owing its stop must hold this one too.
  const barrier = await findTeamSwitchStop(ctx, { chatroomId: args.chatroomId });
  if (barrier) return { allowed: false, reason: 'stopped' };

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
    if (!task || task.chatroomId !== args.chatroomId) return { allowed: false, reason: 'stopped' };
    if (task._creationTime <= active.updatedAt) {
      // A pre-assignment task may still be delivered by replacing a worker the
      // user already has running for this slot (a new-session task delivery).
      // A stale task after a stop has no live worker and stays refused, so the
      // task remains pending for a later explicit start.
      const replacing = await hasLiveWorker(ctx, {
        chatroomId: args.chatroomId,
        role: args.role,
        machineId: args.machineId,
      });
      if (!replacing) return { allowed: false, reason: 'stopped' };
    }
  }

  return { allowed: true };
}

/**
 * Whether an explicitly started worker is currently projected live for this
 * role on this machine. This is the only distinction between "replacing an
 * already started worker" and "waking a stopped slot with a stale task".
 */
async function hasLiveWorker(
  ctx: MutationCtx,
  input: { chatroomId: Id<'chatroom_rooms'>; role: string; machineId: string }
): Promise<boolean> {
  const role = input.role.trim().toLowerCase();
  const rows = await ctx.db
    .query('chatroom_agentRoleStatusReadModel')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', input.chatroomId))
    .take(AGENT_OPERATION_BUDGET.statusRows);
  return rows.some(
    // fallow-ignore-next-line complexity
    (row) =>
      row.role.trim().toLowerCase() === role &&
      row.machineId === input.machineId &&
      (row.status === 'starting' || row.status === 'waiting' || row.status === 'working') &&
      (row.observedPid !== undefined || row.status !== 'starting')
  );
}
