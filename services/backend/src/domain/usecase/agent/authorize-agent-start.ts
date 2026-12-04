import { AGENT_OPERATION_BUDGET } from './agent-operation-limits';
import { getLastSentLaunchRequestForRole } from './get-last-sent-launch-request';
import type { RoomOwnerMachineScope } from './room-owner-machine';
import { findTeamSwitchStop } from './team-switch-stop';
import { normalizeWorkingDir } from './workspace-match';
import type { Id, Doc } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import type {
  AgentLaunchConfiguration,
  LaunchIntent,
} from '../../../../convex/validators/agent_lifecycle_fact';
import { AgentStartReasonCode } from '../../entities/agent';
import { isActiveWorkspace } from '../../entities/workspace';
import { resolveActiveTeam } from '../team/active-team-structure';
import { listActiveWorkspaces } from '../workspace/list-active-workspaces';

type StartAuthorizationContext = {
  chatroomId: Id<'chatroom_rooms'>;
  role: string;
  machineId: string;
  /** Room-owner scope already verified by the public endpoint this transaction. */
  scope?: RoomOwnerMachineScope | undefined;
};

type ActiveAssignment = NonNullable<Awaited<ReturnType<typeof resolveActiveTeam>>>['active'];

/**
 * Authorization purpose.
 *
 * - `admission` runs before a provider launch. A configured request must match
 *   the effective launch snapshot; the config-less compatibility path keeps the
 *   legacy fallback and refuses after a switch.
 * - `current_spawn` validates a current fact's exact binding and never re-runs
 *   the mutable autonomous task policy.
 * - `legacy_spawn` decodes an old config-less fact under the same compatibility
 *   guards as config-less admission.
 */
export type AuthorizeAgentStartArgs = StartAuthorizationContext &
  (
    | {
        purpose: 'admission';
        configuration?: LaunchIntent | undefined;
        reason?: string | undefined;
        taskId?: Id<'chatroom_tasks'> | undefined;
      }
    | { purpose: 'current_spawn'; configuration: AgentLaunchConfiguration }
    | { purpose: 'legacy_spawn' }
  );

export type AuthorizeAgentStartReason =
  'stopped' | 'disabled' | 'not_configured' | 'configuration_changed';

type AuthorizedLaunch = {
  launchRequest: Doc<'chatroom_agentLastSentLaunchRequests'>;
  workspaceId: Id<'chatroom_workspaces'> | null;
};

export type AuthorizeAgentStartResult =
  ({ allowed: true } & AuthorizedLaunch) | { allowed: false; reason: AuthorizeAgentStartReason };

const AUTONOMOUS_WAKE_REASONS: ReadonlySet<string> = new Set([
  AgentStartReasonCode.PLATFORM_PENDING_TASK_WAKE,
  AgentStartReasonCode.PLATFORM_TASK_MONITOR_NUDGE,
  AgentStartReasonCode.PLATFORM_TASK_START_IN_NEW_SESSION,
]);

function sameDir(a: string, b: string): boolean {
  return normalizeWorkingDir(a) === normalizeWorkingDir(b);
}

/**
 * The exact unscoped snapshot for the active structure. Only this key may
 * authorize an explicitly unscoped binding; it never selects a scoped row.
 */
async function readExactUnscopedSnapshot(
  ctx: MutationCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; teamStructureId: string; role: string }
): Promise<Doc<'chatroom_agentLastSentLaunchRequests'> | null> {
  const requestKey = `${args.chatroomId}:${args.teamStructureId}:${args.role}`;
  const snapshot = await ctx.db
    .query('chatroom_agentLastSentLaunchRequests')
    .withIndex('by_requestKey', (q) => q.eq('requestKey', requestKey))
    .first();
  if (snapshot?.workspaceId !== undefined) return null;
  return snapshot;
}

/**
 * A snapshot may authorize only when it names the requested room, active
 * structure, normalized role, machine, harness, model and directory. The
 * checks hold even when a scoped lookup already matched the workspace.
 */
// fallow-ignore-next-line complexity
function snapshotMatchesIntent(
  snapshot: Doc<'chatroom_agentLastSentLaunchRequests'>,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    teamStructureId: string;
    role: string;
    machineId: string;
    intent: LaunchIntent;
  }
): boolean {
  return (
    snapshot.chatroomId === args.chatroomId &&
    snapshot.teamStructureId === args.teamStructureId &&
    snapshot.role.trim().toLowerCase() === args.role &&
    snapshot.machineId === args.machineId &&
    snapshot.agentHarness === args.intent.agentHarness &&
    snapshot.model.trim() === (args.intent.model ?? '').trim() &&
    sameDir(snapshot.workingDir, args.intent.workingDir)
  );
}

/**
 * Compatibility path for config-less admission and decoded legacy spawns.
 * After a switch the request carries no configuration and cannot be trusted
 * against the new scope. Otherwise the existing room/role fallback applies.
 */
// fallow-ignore-next-line complexity
async function authorizeConfigless(
  ctx: MutationCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    role: string;
    machineId: string;
    switched: boolean;
  }
): Promise<AuthorizeAgentStartResult> {
  if (args.switched) return { allowed: false, reason: 'stopped' };
  const launchRequest = await getLastSentLaunchRequestForRole(ctx, {
    chatroomId: args.chatroomId,
    role: args.role,
  });
  if (!launchRequest || launchRequest.machineId !== args.machineId)
    return { allowed: false, reason: 'not_configured' };
  return { allowed: true, launchRequest, workspaceId: launchRequest.workspaceId ?? null };
}

/**
 * Configured admission: match the active room/machine/path workspace, else the
 * exact unscoped key. Then apply the autonomous wake/task policy.
 */
// fallow-ignore-next-line complexity
async function authorizeConfiguredAdmission(
  ctx: MutationCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    role: string;
    machineId: string;
    reason?: string | undefined;
    taskId?: Id<'chatroom_tasks'> | undefined;
    proposed: LaunchIntent;
    active: ActiveAssignment | null;
    normalizedRole: string;
  }
): Promise<AuthorizeAgentStartResult> {
  const workspaces = await listActiveWorkspaces(ctx, args.chatroomId);
  const workspace = workspaces.find(
    (ws) => ws.machineId === args.machineId && sameDir(ws.workingDir, args.proposed.workingDir)
  );

  let launchRequest: Doc<'chatroom_agentLastSentLaunchRequests'> | null = null;
  let workspaceId: Id<'chatroom_workspaces'> | null = null;

  if (workspace) {
    if (!args.active) return { allowed: false, reason: 'not_configured' };
    launchRequest = await getLastSentLaunchRequestForRole(ctx, {
      chatroomId: args.chatroomId,
      role: args.role,
      teamStructureId: args.active.teamStructureId,
      workspaceId: workspace._id,
      workspace,
    });
    if (
      !launchRequest ||
      !snapshotMatchesIntent(launchRequest, {
        chatroomId: args.chatroomId,
        teamStructureId: args.active.teamStructureId,
        role: args.normalizedRole,
        machineId: args.machineId,
        intent: args.proposed,
      })
    )
      return { allowed: false, reason: 'not_configured' };
    // A compatible unscoped fallback is still an admission for this workspace.
    workspaceId = workspace._id;
  } else {
    // Genuinely legacy pre-workspace caller: only its exact unscoped snapshot,
    // identified by machine and path, may authorize the launch.
    if (!args.active) return { allowed: false, reason: 'not_configured' };
    const legacy = await readExactUnscopedSnapshot(ctx, {
      chatroomId: args.chatroomId,
      teamStructureId: args.active.teamStructureId,
      role: args.normalizedRole,
    });
    if (
      !legacy ||
      !snapshotMatchesIntent(legacy, {
        chatroomId: args.chatroomId,
        teamStructureId: args.active.teamStructureId,
        role: args.normalizedRole,
        machineId: args.machineId,
        intent: args.proposed,
      })
    )
      return { allowed: false, reason: 'not_configured' };
    launchRequest = legacy;
    workspaceId = null;
  }

  if (args.reason && AUTONOMOUS_WAKE_REASONS.has(args.reason) && args.active) {
    if (!args.taskId) return { allowed: false, reason: 'stopped' };
    const task = await ctx.db.get('chatroom_tasks', args.taskId);
    if (!task || task.chatroomId !== args.chatroomId) return { allowed: false, reason: 'stopped' };
    if (task._creationTime <= args.active.updatedAt) {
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

  return { allowed: true, launchRequest, workspaceId };
}

/**
 * Current spawn replay. The bound workspace (or explicit unscoped identity) is
 * re-read and the exact effective snapshot plus request version must still
 * match. No workspace scan and no role-only lookup: a replaced config, removed
 * workspace or superseding scoped snapshot is `configuration_changed`.
 */
// fallow-ignore-next-line complexity
async function authorizeCurrentSpawn(
  ctx: MutationCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    role: string;
    machineId: string;
    configuration: AgentLaunchConfiguration;
    active: ActiveAssignment | null;
    normalizedRole: string;
  }
): Promise<AuthorizeAgentStartResult> {
  if (!args.active) return { allowed: false, reason: 'configuration_changed' };

  const binding = args.configuration.binding;
  let launchRequest: Doc<'chatroom_agentLastSentLaunchRequests'> | null = null;
  let workspaceId: Id<'chatroom_workspaces'> | null = null;

  if (binding.workspaceId !== null) {
    const workspace = await ctx.db.get('chatroom_workspaces', binding.workspaceId);
    if (
      !workspace ||
      workspace.chatroomId !== args.chatroomId ||
      !isActiveWorkspace(workspace.removedAt) ||
      workspace.machineId !== args.machineId ||
      !sameDir(workspace.workingDir, args.configuration.workingDir)
    )
      return { allowed: false, reason: 'configuration_changed' };
    launchRequest = await getLastSentLaunchRequestForRole(ctx, {
      chatroomId: args.chatroomId,
      role: args.role,
      teamStructureId: args.active.teamStructureId,
      workspaceId: binding.workspaceId,
      workspace,
    });
    workspaceId = binding.workspaceId;
  } else {
    // An explicitly unscoped binding keeps unscoped identity regardless of
    // which workspaces now exist.
    launchRequest = await readExactUnscopedSnapshot(ctx, {
      chatroomId: args.chatroomId,
      teamStructureId: args.active.teamStructureId,
      role: args.normalizedRole,
    });
    workspaceId = null;
  }

  if (
    !launchRequest ||
    !snapshotMatchesIntent(launchRequest, {
      chatroomId: args.chatroomId,
      teamStructureId: args.active.teamStructureId,
      role: args.normalizedRole,
      machineId: args.machineId,
      intent: args.configuration,
    })
  )
    return { allowed: false, reason: 'configuration_changed' };

  if (launchRequest._id !== binding.snapshotId || launchRequest.requestId !== binding.requestId)
    return { allowed: false, reason: 'configuration_changed' };

  return { allowed: true, launchRequest, workspaceId };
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
  const normalizedRole = args.role.trim().toLowerCase();
  if (members && members.size > 0 && !members.has(normalizedRole))
    return { allowed: false, reason: 'not_configured' };

  // A marked team-switch stop blocks every process launch for the room, even a
  // legacy authorize request from a pre-upgrade daemon. The barrier is
  // room-wide: another machine still owing its stop must hold this one too.
  const barrier = await findTeamSwitchStop(ctx, { chatroomId: args.chatroomId });
  if (barrier) return { allowed: false, reason: 'stopped' };

  if (args.purpose === 'current_spawn') {
    return authorizeCurrentSpawn(ctx, {
      chatroomId: args.chatroomId,
      role: args.role,
      machineId: args.machineId,
      configuration: args.configuration,
      active,
      normalizedRole,
    });
  }

  const switched = active?.teamStopWatermarks !== undefined;

  if (args.purpose === 'legacy_spawn') {
    return authorizeConfigless(ctx, {
      chatroomId: args.chatroomId,
      role: args.role,
      machineId: args.machineId,
      switched,
    });
  }

  if (args.configuration === undefined) {
    return authorizeConfigless(ctx, {
      chatroomId: args.chatroomId,
      role: args.role,
      machineId: args.machineId,
      switched,
    });
  }

  return authorizeConfiguredAdmission(ctx, {
    chatroomId: args.chatroomId,
    role: args.role,
    machineId: args.machineId,
    reason: args.reason,
    taskId: args.taskId,
    proposed: args.configuration,
    active,
    normalizedRole,
  });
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
