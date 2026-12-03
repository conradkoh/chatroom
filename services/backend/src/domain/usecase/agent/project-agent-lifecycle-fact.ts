import { agentExited as agentExitedUseCase } from './agent-exited';
import { applyAgentActivityHeartbeat } from './apply-agent-activity-heartbeat';
import { getLastSentLaunchRequestForRole } from './get-last-sent-launch-request';
import { projectAgentRoleStatusReadModel } from './project-agent-role-status-read-model';
import { reconcileAgentStatusAfterStop } from './reconcile-agent-status-after-stop';
import { registerSpawnedAgentIfAuthorized } from './register-spawned-agent';
import { finishTeamSwitchStop, shouldDropTeamSwitchObservation } from './team-switch-stop';
import { transitionAgentStatus } from './transition-agent-status';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { onAgentExited } from '../../../events/agent/on-agent-exited';
import { isActiveTeamMemberRole } from '../team/active-team-structure';

/**
 * Applies the switch gate and active-membership guard to a daemon room
 * observation before any side effect. `user` stays allowed for human rendering.
 */
async function dropReasonForObservation(
  ctx: MutationCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    role: string;
    machineId: string;
    emittedAt: number;
  }
): Promise<'role_not_in_team' | 'team_switch' | null> {
  if (
    args.role.trim().toLowerCase() !== 'user' &&
    !(await isActiveTeamMemberRole(ctx, args.chatroomId, args.role))
  )
    return 'role_not_in_team';
  if (
    await shouldDropTeamSwitchObservation(ctx, {
      chatroomId: args.chatroomId,
      machineId: args.machineId,
      emittedAt: args.emittedAt,
    })
  )
    return 'team_switch';
  return null;
}

export type AgentLifecycleFactInput =
  | {
      kind: 'activity';
      chatroomId: Id<'chatroom_rooms'>;
      role: string;
      action: string;
      taskId?: Id<'chatroom_tasks'> | undefined;
      revisionKey: string;
      emittedAt: number;
    }
  | {
      kind: 'spawned';
      chatroomId: Id<'chatroom_rooms'>;
      role: string;
      pid: number;
      model?: string | undefined;
      reason?: string | undefined;
      harnessSessionId?: string | undefined;
      revisionKey: string;
      emittedAt: number;
    }
  | {
      kind: 'exited';
      chatroomId: Id<'chatroom_rooms'>;
      role: string;
      pid: number;
      stopReason?: string | undefined;
      stopSignal?: string | undefined;
      exitCode?: number | undefined;
      signal?: string | undefined;
      agentHarness?: string | undefined;
      revisionKey: string;
      emittedAt: number;
    }
  | {
      kind: 'turn_failed';
      chatroomId: Id<'chatroom_rooms'>;
      role: string;
      taskId?: Id<'chatroom_tasks'> | undefined;
      harnessSessionId?: string | undefined;
      turnId: string;
      status: string;
      source: string;
      error?: string | undefined;
      revisionKey: string;
      emittedAt: number;
    }
  | {
      kind: 'status';
      chatroomId: Id<'chatroom_rooms'>;
      role: string;
      status: 'offline' | 'starting' | 'waiting' | 'working' | 'stopping' | 'error';
      errorSource?: 'configuration' | 'runtime' | 'task' | 'stop' | undefined;
      errorCode?: string | undefined;
      errorMessage?: string | undefined;
      revisionKey: string;
      emittedAt: number;
    }
  | {
      kind: 'chatroom_shutdown_complete';
      chatroomId: Id<'chatroom_rooms'>;
      commandId: Id<'chatroom_machineCommandInbox'>;
      finalizeChatroom?: boolean | undefined;
      revisionKey: string;
      emittedAt: number;
    }
  | { kind: 'cleared_all_pids'; revisionKey: string; emittedAt: number };

export async function projectAgentLifecycleFact(
  ctx: MutationCtx,
  args: { machineId: string; fact: AgentLifecycleFactInput }
): Promise<{
  success: true;
  skipped?: boolean | undefined;
  clearedCount?: number | undefined;
  reconciledExecutionCount?: number | undefined;
  reconciledRoleCount?: number | undefined;
  rejectionReason?: string | undefined;
}> {
  const { machineId, fact } = args;

  // Shutdown facts are handled before the switch/floor guard: they are the only
  // authority that may complete a marked stop and advance a watermark.
  if (fact.kind === 'chatroom_shutdown_complete') {
    const command = await ctx.db.get('chatroom_machineCommandInbox', fact.commandId);
    if (!command || command.machineId !== machineId) {
      return { success: true, skipped: true, rejectionReason: 'command_not_found' };
    }

    if (command.teamSwitchChatroomId !== undefined) {
      // Only a claimed marked stop for the same room and machine may complete.
      if (command.status !== 'pending' && command.status !== 'processing') {
        return { success: true, skipped: true, rejectionReason: 'command_not_processing' };
      }
      // A pending row with no claim is a fresh queue entry, not evidence that a
      // daemon ever received the stop. Claiming increments `attemptCount`, and
      // lease recovery preserves it, so a positive count proves a prior claim.
      if ((command.attemptCount ?? 0) <= 0) {
        return { success: true, skipped: true, rejectionReason: 'command_not_claimed' };
      }
      if (
        command.command.type !== 'agent.stop' ||
        command.command.chatroomId !== fact.chatroomId ||
        command.teamSwitchChatroomId !== fact.chatroomId
      ) {
        return { success: true, skipped: true, rejectionReason: 'command_mismatch' };
      }
      const result = await finishTeamSwitchStop(ctx, {
        command,
        machineId,
        emittedAt: fact.emittedAt,
        revisionKey: fact.revisionKey,
      });
      return { success: true, reconciledRoleCount: result.reconciledRoleCount };
    }

    if (command.status !== 'processing') {
      return { success: true, skipped: true, rejectionReason: 'command_not_processing' };
    }
    let reconciledRoleCount = 0;
    const payload = command.command;
    if (payload.type === 'agent.stop' && payload.chatroomId === fact.chatroomId) {
      const reconciled = await reconcileAgentStatusAfterStop(ctx, {
        machineId,
        scope: {
          chatroomId: fact.chatroomId,
          role: payload.role,
          workingDir: payload.workingDir,
        },
        emittedAt: fact.emittedAt,
        revisionKey: fact.revisionKey,
      });
      reconciledRoleCount = reconciled.reconciledCount;
    }
    await ctx.db.delete('chatroom_machineCommandInbox', command._id);
    return { success: true, reconciledRoleCount };
  }

  if (fact.kind !== 'cleared_all_pids') {
    const dropped = await dropReasonForObservation(ctx, {
      chatroomId: fact.chatroomId,
      role: fact.role,
      machineId,
      emittedAt: fact.emittedAt,
    });
    if (dropped) return { success: true, skipped: true, rejectionReason: dropped };
  }

  if (fact.kind === 'activity') {
    await applyAgentActivityHeartbeat(ctx, { ...fact, machineId });
    return { success: true };
  }
  if (fact.kind === 'cleared_all_pids') {
    const rows = await ctx.db
      .query('chatroom_agentRoleStatusReadModel')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .collect();
    let clearedCount = 0;
    for (const row of rows) {
      if (row.observedPid !== undefined) clearedCount++;
      await projectAgentRoleStatusReadModel(ctx, {
        chatroomId: row.chatroomId,
        workspaceId: row.workspaceId,
        role: row.role,
        event: { status: 'offline' },
        sourceMachineId: machineId,
        sourceEventAt: fact.emittedAt,
        sourceRevisionKey: fact.revisionKey,
        clearObservedPid: true,
        observedAt: fact.emittedAt,
      });
    }
    return { success: true, clearedCount };
  }
  if (fact.kind === 'exited') {
    const result = await agentExitedUseCase(ctx, {
      ...fact,
      machineId,
      revisionKey: fact.revisionKey,
      emittedAt: fact.emittedAt,
    });
    // Team-switch task reassignment is a side effect of a real team switch, not of the
    // role-status observation. A `stale_event` drop must not lose it: the daemon treats
    // `skipped` as delivered and never retries. This narrows the "dropped fact has no
    // side effects" rule to the read model and participant state. The participant patch
    // stays applied-only, and the stale fact never touches the read-model row.
    // `not_configured` and `machine_mismatch` do not reassign: the reporting machine
    // does not own the role.
    if (result.applied || result.reason === 'stale_event') await onAgentExited(ctx, fact);
    return {
      success: true,
      skipped: !result.applied,
      ...(result.reason ? { rejectionReason: result.reason } : {}),
    };
  }
  if (fact.kind === 'turn_failed') {
    const launchRequest = await getLastSentLaunchRequestForRole(ctx, {
      chatroomId: fact.chatroomId,
      role: fact.role,
    });
    if (!launchRequest || launchRequest.machineId !== machineId)
      return { success: true, skipped: true, rejectionReason: 'not_configured' };
    await transitionAgentStatus(
      ctx,
      fact.chatroomId,
      fact.role,
      'agent.turnFailed',
      undefined,
      {
        status: 'error',
        errorSource: 'runtime',
        errorCode: fact.status,
        errorMessage: `${fact.source}${fact.error ? `: ${fact.error}` : ''}`,
      },
      { machineId, emittedAt: fact.emittedAt, revisionKey: fact.revisionKey }
    );
    return { success: true };
  }
  if (fact.kind === 'status') {
    const launchRequest = await getLastSentLaunchRequestForRole(ctx, {
      chatroomId: fact.chatroomId,
      role: fact.role,
    });
    if (!launchRequest || launchRequest.machineId !== machineId)
      return { success: true, skipped: true, rejectionReason: 'not_configured' };
    const result = await projectAgentRoleStatusReadModel(ctx, {
      chatroomId: fact.chatroomId,
      role: fact.role,
      event: {
        status: fact.status,
        ...(fact.errorSource
          ? {
              errorSource: fact.errorSource,
              errorCode: fact.errorCode ?? 'daemon.status',
              errorMessage: fact.errorMessage,
            }
          : {}),
      },
      launchRequest,
      agentType: launchRequest.agentType,
      sourceMachineId: machineId,
      sourceEventAt: fact.emittedAt,
      sourceRevisionKey: fact.revisionKey,
    });
    return {
      success: true,
      skipped: !result.applied,
      ...(!result.applied ? { rejectionReason: result.reason } : {}),
    };
  }
  const registration = await registerSpawnedAgentIfAuthorized(ctx, {
    ...fact,
    machineId,
  });
  if (!registration.accepted)
    return { success: true, skipped: true, rejectionReason: registration.reason };
  return { success: true };
}
