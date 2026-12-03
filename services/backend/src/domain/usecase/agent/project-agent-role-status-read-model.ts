import { isEphemeralAgentRole } from '@workspace/shared/domain/agent-role';
import type { ChatroomAgentActivityStatusValue } from '@workspace/shared/domain/chatroom-agent-activity-status';

import { getLastSentLaunchRequestForRole } from './get-last-sent-launch-request';
import { shouldDropTeamSwitchObservation } from './team-switch-observation';
import type { Id, Doc } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { omitUndefined } from '../../../../convex/lib/omitUndefined';
import { touchBreakoutAttention } from '../breakout/breakout-attention';
import { findActiveAssignedTaskForRole } from '../task/find-acknowledged-task-for-role';
import { isActiveTeamMemberRole } from '../team/active-team-structure';

export type AgentRoleStatusReadModelStatus = ChatroomAgentActivityStatusValue;

export type StatusEvent = {
  status: AgentRoleStatusReadModelStatus;
  errorSource?: 'configuration' | 'runtime' | 'task' | 'stop' | undefined;
  errorCode?: string | undefined;
  errorMessage?: string | undefined;
};

export type RoleStatusDropReason =
  'room_missing' | 'machine_mismatch' | 'stale_event' | 'role_not_in_team' | 'team_switch';

export type ProjectRoleStatusResult =
  { applied: true } | { applied: false; reason: RoleStatusDropReason };

const TERMINAL_ROLE_STATUSES = new Set<AgentRoleStatusReadModelStatus>(['error', 'offline']);

/**
 * Logs a dropped role-status projection, but only for terminal statuses. Working and
 * heartbeat drops are frequent and expected, so they stay silent.
 */
function warnIfDroppedTerminalStatus(
  reason: RoleStatusDropReason,
  details: {
    chatroomId: Id<'chatroom_rooms'>;
    role: string;
    status: AgentRoleStatusReadModelStatus;
    machineId: string | undefined;
    sourceEventAt: number | undefined;
    lastEventAt: number | undefined;
  }
): void {
  if (!TERMINAL_ROLE_STATUSES.has(details.status)) return;
  console.warn('[agents] dropped terminal role status', {
    reason,
    status: details.status,
    chatroomId: details.chatroomId,
    role: details.role,
    machineId: details.machineId,
    sourceEventAt: details.sourceEventAt,
    lastEventAt: details.lastEventAt,
    deltaMs:
      details.sourceEventAt !== undefined && details.lastEventAt !== undefined
        ? details.lastEventAt - details.sourceEventAt
        : undefined,
  });
}

export function statusEventForAgentEvent(lastStatus: string): StatusEvent {
  if (lastStatus === 'agent.waiting' || lastStatus === 'task.completed')
    return { status: 'waiting' };
  if (
    lastStatus === 'agent.awaitingHandoff' ||
    lastStatus === 'task.inProgress' ||
    lastStatus === 'task.acknowledged'
  )
    return { status: 'working' };
  if (
    lastStatus === 'agent.requestStart' ||
    lastStatus === 'agent.restart' ||
    lastStatus === 'agent.restartPhase' ||
    lastStatus === 'agent.registered' ||
    lastStatus === 'agent.started' ||
    lastStatus === 'agent.sessionResumeRequested'
  )
    return { status: 'starting' };
  if (lastStatus === 'agent.startFailed' || lastStatus === 'agent.providerUnavailable')
    return {
      status: 'error',
      errorSource: lastStatus === 'agent.providerUnavailable' ? 'runtime' : 'configuration',
      errorCode: lastStatus,
      errorMessage: `Agent reported ${lastStatus}`,
    };
  if (lastStatus === 'agent.sessionResumeFailed' || lastStatus === 'agent.sessionReopenRetry')
    return {
      status: 'error',
      errorSource: 'runtime',
      errorCode: lastStatus,
      errorMessage: `Agent reported ${lastStatus}`,
    };
  return { status: 'offline' };
}

/**
 * Finds the read-model row for a role. Workspace-scoped rows are looked up
 * through the workspace index; rows without a workspace fall back to the
 * chatroom/role index. Shared by the projection and last-seen touch paths so
 * both resolve the same row.
 */
async function findAgentRoleStatusRow(
  ctx: MutationCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    workspaceId?: Id<'chatroom_workspaces'> | undefined;
    role: string;
  }
) {
  return args.workspaceId
    ? await ctx.db
        .query('chatroom_agentRoleStatusReadModel')
        .withIndex('by_chatroom_workspace_role', (q) =>
          q
            .eq('chatroomId', args.chatroomId)
            .eq('workspaceId', args.workspaceId)
            .eq('role', args.role)
        )
        .first()
    : await ctx.db
        .query('chatroom_agentRoleStatusReadModel')
        .withIndex('by_chatroom_role', (q) =>
          q.eq('chatroomId', args.chatroomId).eq('role', args.role)
        )
        .first();
}

export async function projectAgentRoleStatusReadModel(
  ctx: MutationCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    workspaceId?: Id<'chatroom_workspaces'> | undefined;
    role: string;
    event?: StatusEvent | undefined;
    launchRequest?: Doc<'chatroom_agentLastSentLaunchRequests'> | undefined;
    agentType?: Doc<'chatroom_participants'>['agentType'] | undefined;
    lastSeenAt?: number | undefined;
    lastSeenAction?: string | undefined;
    observedPid?: number | undefined;
    observedAt?: number | undefined;
    clearObservedPid?: boolean | undefined;
    sourceMachineId?: string | undefined;
    sourceEventAt?: number | undefined;
    sourceRevisionKey?: string | undefined;
    /** Skip the team-switch gate (verified switch-completion reconciliation only). */
    bypassSwitchGuard?: boolean | undefined;
    /** Keep the exact workspace row; never reselect a shared role's launch. */
    skipLaunchRequestLookup?: boolean | undefined;
  }
): Promise<ProjectRoleStatusResult> {
  const role = args.role.trim().toLowerCase();
  const status = args.event?.status ?? 'offline';
  const room = await ctx.db.get('chatroom_rooms', args.chatroomId);
  if (!room) {
    warnIfDroppedTerminalStatus('room_missing', {
      chatroomId: args.chatroomId,
      role,
      status,
      machineId: args.sourceMachineId,
      sourceEventAt: args.sourceEventAt,
      lastEventAt: undefined,
    });
    return { applied: false, reason: 'room_missing' };
  }

  // Final membership guard: with an active assignment only the active team's
  // roles may be projected. Pre-assignment legacy rooms keep compatibility
  // behaviour, and `user` stays renderable as a human participant.
  if (role !== 'user' && !(await isActiveTeamMemberRole(ctx, args.chatroomId, role))) {
    warnIfDroppedTerminalStatus('role_not_in_team', {
      chatroomId: args.chatroomId,
      role,
      status,
      machineId: args.sourceMachineId,
      sourceEventAt: args.sourceEventAt,
      lastEventAt: undefined,
    });
    return { applied: false, reason: 'role_not_in_team' };
  }

  // Daemon observations minted during an outstanding switch, or at/below the
  // machine's low-water mark, cannot revive or overwrite the switch projection.
  if (
    !args.bypassSwitchGuard &&
    args.sourceMachineId !== undefined &&
    (await shouldDropTeamSwitchObservation(ctx, {
      chatroomId: args.chatroomId,
      machineId: args.sourceMachineId,
      emittedAt: args.sourceEventAt,
    }))
  ) {
    warnIfDroppedTerminalStatus('team_switch', {
      chatroomId: args.chatroomId,
      role,
      status,
      machineId: args.sourceMachineId,
      sourceEventAt: args.sourceEventAt,
      lastEventAt: undefined,
    });
    return { applied: false, reason: 'team_switch' };
  }

  const launchRequest = args.skipLaunchRequestLookup
    ? undefined
    : (args.launchRequest ??
      (await getLastSentLaunchRequestForRole(ctx, {
        chatroomId: args.chatroomId,
        role,
        ...(args.workspaceId ? { workspaceId: args.workspaceId } : {}),
      })));
  const event = args.event ?? { status: 'offline' as const };
  const now = Date.now();
  const workspaceId = launchRequest?.workspaceId ?? args.workspaceId;
  const existing = await findAgentRoleStatusRow(ctx, {
    chatroomId: args.chatroomId,
    workspaceId,
    role,
  });
  // Lifecycle facts are retried by the daemon outbox and can arrive out of
  // order after reconnect. Only accept a newer observation for this role.
  if (args.sourceMachineId && existing?.machineId && existing.machineId !== args.sourceMachineId) {
    warnIfDroppedTerminalStatus('machine_mismatch', {
      chatroomId: args.chatroomId,
      role,
      status,
      machineId: args.sourceMachineId,
      sourceEventAt: args.sourceEventAt,
      lastEventAt: existing.lastEventAt,
    });
    return { applied: false, reason: 'machine_mismatch' };
  }
  if (
    existing &&
    args.sourceEventAt !== undefined &&
    existing.lastEventAt !== undefined &&
    (args.sourceEventAt < existing.lastEventAt ||
      (args.sourceEventAt === existing.lastEventAt &&
        args.sourceRevisionKey !== undefined &&
        existing.revisionKey !== undefined &&
        args.sourceRevisionKey <= existing.revisionKey))
  ) {
    warnIfDroppedTerminalStatus('stale_event', {
      chatroomId: args.chatroomId,
      role,
      status,
      machineId: args.sourceMachineId ?? existing.machineId,
      sourceEventAt: args.sourceEventAt,
      lastEventAt: existing.lastEventAt,
    });
    return { applied: false, reason: 'stale_event' };
  }
  const activeTask =
    event.status === 'working'
      ? await findActiveAssignedTaskForRole(ctx, { chatroomId: args.chatroomId, role })
      : null;
  const error =
    event.errorCode && event.errorSource
      ? {
          source: event.errorSource,
          code: event.errorCode,
          message: event.errorMessage ?? event.errorCode,
          occurredAt: now,
        }
      : undefined;
  const fields = omitUndefined({
    chatroomId: args.chatroomId,
    workspaceId,
    role,
    roleKind: isEphemeralAgentRole(role) ? ('ephemeral' as const) : ('persistent' as const),
    agentType: args.agentType ?? launchRequest?.agentType ?? existing?.agentType,
    status: event.status,
    machineId: args.sourceMachineId ?? launchRequest?.machineId ?? existing?.machineId,
    workingDir: launchRequest?.workingDir ?? existing?.workingDir,
    ...(args.observedPid !== undefined ? { observedPid: args.observedPid } : {}),
    ...(args.observedAt !== undefined ? { observedAt: args.observedAt } : {}),
    ...(args.lastSeenAt !== undefined
      ? { lastSeenAt: args.lastSeenAt }
      : existing?.lastSeenAt !== undefined
        ? { lastSeenAt: existing.lastSeenAt }
        : {}),
    ...(args.lastSeenAction !== undefined ? { lastSeenAction: args.lastSeenAction } : {}),
    ...(args.sourceEventAt !== undefined ? { lastEventAt: args.sourceEventAt } : {}),
    ...(args.sourceRevisionKey !== undefined ? { revisionKey: args.sourceRevisionKey } : {}),
    activeWork: activeTask ? { kind: 'task' as const, id: activeTask._id } : undefined,
    error,
    projectedAt: now,
  });
  if (existing) {
    await ctx.db.patch('chatroom_agentRoleStatusReadModel', existing._id, fields);
    if (args.clearObservedPid) {
      await ctx.db.patch('chatroom_agentRoleStatusReadModel', existing._id, {
        observedPid: undefined,
        observedAt: args.observedAt ?? now,
      });
    }
  } else await ctx.db.insert('chatroom_agentRoleStatusReadModel', fields);

  // A role entering `error` needs the user's attention; a repeated error does not re-raise it.
  if (
    event.status === 'error' &&
    existing?.status !== 'error' &&
    room.breakoutParentId !== undefined
  ) {
    await touchBreakoutAttention(ctx, {
      chatroomId: args.chatroomId,
      trigger: 'agent_error',
      role,
      now,
    });
  }
  return { applied: true };
}

export async function touchAgentRoleStatusLastSeen(
  ctx: MutationCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    role: string;
    lastSeenAt?: number | undefined;
    lastSeenAction?: string | undefined;
    agentType?: Doc<'chatroom_participants'>['agentType'] | undefined;
    machineId?: string | undefined;
    eventAt?: number | undefined;
    revisionKey?: string | undefined;
  }
): Promise<boolean> {
  const role = args.role.trim().toLowerCase();
  if (role !== 'user' && !(await isActiveTeamMemberRole(ctx, args.chatroomId, role))) return false;
  if (
    args.machineId !== undefined &&
    (await shouldDropTeamSwitchObservation(ctx, {
      chatroomId: args.chatroomId,
      machineId: args.machineId,
      emittedAt: args.eventAt,
    }))
  )
    return false;
  const launchRequest = await getLastSentLaunchRequestForRole(ctx, {
    chatroomId: args.chatroomId,
    role,
  });
  const workspaceId = launchRequest?.workspaceId;
  const existing = await findAgentRoleStatusRow(ctx, {
    chatroomId: args.chatroomId,
    workspaceId,
    role,
  });
  if (!existing) return false;
  // A machine may only touch its own row. A legacy row with no machine id is
  // not claimed by any daemon, so another machine's heartbeat cannot adopt it.
  if (args.machineId !== undefined && existing.machineId !== args.machineId) return false;
  if (
    args.eventAt !== undefined &&
    existing.lastEventAt !== undefined &&
    (args.eventAt < existing.lastEventAt ||
      (args.eventAt === existing.lastEventAt &&
        args.revisionKey !== undefined &&
        existing.revisionKey !== undefined &&
        args.revisionKey <= existing.revisionKey))
  )
    return false;
  await ctx.db.patch('chatroom_agentRoleStatusReadModel', existing._id, {
    lastSeenAt: args.lastSeenAt ?? Date.now(),
    projectedAt: Date.now(),
    ...(args.lastSeenAction !== undefined ? { lastSeenAction: args.lastSeenAction } : {}),
    ...(args.agentType !== undefined ? { agentType: args.agentType } : {}),
  });
  return true;
}
