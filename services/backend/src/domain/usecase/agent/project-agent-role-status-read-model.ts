import { isEphemeralAgentRole } from '@workspace/shared/domain/agent-role';
import type { ChatroomAgentActivityStatusValue } from '@workspace/shared/domain/chatroom-agent-activity-status';

import { getLastSentLaunchRequestForRole } from './get-last-sent-launch-request';
import {
  compareOutboxOrder,
  shouldDropTeamSwitchObservation,
  type LifecycleOutboxOrder,
} from './team-switch-observation';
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

// fallow-ignore-next-line complexity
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
 * Finds the read-model row for a role. An explicitly supplied workspace ID —
 * including null for the exact unscoped row — selects the workspace index.
 * Omitting the argument falls back to the chatroom/role index for legacy
 * callers. Shared by the projection, state writer and last-seen touch paths so
 * all resolve the same row.
 */
export async function findAgentRoleStatusRow(
  ctx: MutationCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    workspaceId?: Id<'chatroom_workspaces'> | null | undefined;
    role: string;
  }
) {
  if (args.workspaceId !== undefined) {
    return await ctx.db
      .query('chatroom_agentRoleStatusReadModel')
      .withIndex('by_chatroom_workspace_role', (q) =>
        q
          .eq('chatroomId', args.chatroomId)
          .eq('workspaceId', args.workspaceId ?? undefined)
          .eq('role', args.role)
      )
      .first();
  }
  return await ctx.db
    .query('chatroom_agentRoleStatusReadModel')
    .withIndex('by_chatroom_role', (q) => q.eq('chatroomId', args.chatroomId).eq('role', args.role))
    .first();
}

type ObservationRow = Pick<
  Doc<'chatroom_agentRoleStatusReadModel'>,
  'lastEventAt' | 'revisionKey' | 'lastLifecycleOrder'
>;

/**
 * One comparison for a stored row cursor. A durable outbox position is the
 * causal authority: within the same journal a non-increasing sequence is stale.
 * A position from another journal supersedes the stored cursor (the caller has
 * already passed the room floor gate). Only when a position is missing does the
 * legacy timestamp/revision comparison apply.
 */
// fallow-ignore-next-line complexity
function isObservationStale(
  args: {
    sourceEventAt?: number | undefined;
    sourceRevisionKey?: string | undefined;
    sourceOutboxOrder?: LifecycleOutboxOrder | undefined;
    allowEqualOutboxOrder?: boolean | undefined;
  },
  existing: ObservationRow
): boolean {
  const incoming = args.sourceOutboxOrder;
  const recorded = existing.lastLifecycleOrder;
  if (incoming !== undefined && recorded !== undefined) {
    const comparison = compareOutboxOrder(incoming, recorded);
    if (comparison === 'newer') return false;
    // A different journal supersedes the stored cursor (the floor gate already
    // established this fact's standing).
    if (comparison === 'incomparable') return false;
    return !(args.allowEqualOutboxOrder === true && incoming.sequence === recorded.sequence);
  }
  if (args.sourceEventAt === undefined || existing.lastEventAt === undefined) return false;
  if (args.sourceEventAt < existing.lastEventAt) return true;
  return (
    args.sourceEventAt === existing.lastEventAt &&
    args.sourceRevisionKey !== undefined &&
    existing.revisionKey !== undefined &&
    args.sourceRevisionKey <= existing.revisionKey
  );
}

// fallow-ignore-next-line complexity
export async function projectAgentRoleStatusReadModel(
  ctx: MutationCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    workspaceId?: Id<'chatroom_workspaces'> | null | undefined;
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
    /** Causal position from the durable daemon outbox, when the writer has one. */
    sourceOutboxOrder?: LifecycleOutboxOrder | undefined;
    /**
     * Accept a position equal to the row cursor. Used only when the same
     * accepted heartbeat derives its status transition in the same mutation,
     * so its own touch does not make the transition look duplicate.
     */
    allowEqualOutboxOrder?: boolean | undefined;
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
    args.sourceMachineId !== undefined &&
    (await shouldDropTeamSwitchObservation(ctx, {
      chatroomId: args.chatroomId,
      machineId: args.sourceMachineId,
      emittedAt: args.sourceEventAt,
      order: args.sourceOutboxOrder,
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
  // An explicitly supplied workspace ID or null controls row selection and
  // persistence; only an omitted argument derives it from the launch snapshot.
  const workspaceId =
    args.workspaceId === undefined ? launchRequest?.workspaceId : args.workspaceId;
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
    isObservationStale({ ...args, allowEqualOutboxOrder: args.allowEqualOutboxOrder }, existing)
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
    workspaceId: workspaceId ?? undefined,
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
    // Keep the wall clock monotonic for this row even when a legitimate later
    // fact arrives with a smaller wall time after a daemon rollback.
    ...(args.sourceEventAt !== undefined
      ? { lastEventAt: Math.max(args.sourceEventAt, existing?.lastEventAt ?? 0) }
      : {}),
    ...(args.sourceRevisionKey !== undefined ? { revisionKey: args.sourceRevisionKey } : {}),
    ...(args.sourceOutboxOrder !== undefined ? { lastLifecycleOrder: args.sourceOutboxOrder } : {}),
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

// fallow-ignore-next-line complexity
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
    outboxOrder?: LifecycleOutboxOrder | undefined;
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
      order: args.outboxOrder,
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
    isObservationStale(
      {
        sourceEventAt: args.eventAt,
        sourceRevisionKey: args.revisionKey,
        sourceOutboxOrder: args.outboxOrder,
      },
      existing
    )
  )
    return false;
  await ctx.db.patch('chatroom_agentRoleStatusReadModel', existing._id, {
    lastSeenAt: args.lastSeenAt ?? Date.now(),
    projectedAt: Date.now(),
    ...(args.eventAt !== undefined
      ? { lastEventAt: Math.max(args.eventAt, existing.lastEventAt ?? 0) }
      : {}),
    ...(args.outboxOrder !== undefined ? { lastLifecycleOrder: args.outboxOrder } : {}),
    ...(args.lastSeenAction !== undefined ? { lastSeenAction: args.lastSeenAction } : {}),
    ...(args.agentType !== undefined ? { agentType: args.agentType } : {}),
  });
  return true;
}
