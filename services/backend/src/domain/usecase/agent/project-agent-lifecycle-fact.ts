import type { Infer } from 'convex/values';

import { agentExited as agentExitedUseCase } from './agent-exited';
import { applyAgentActivityHeartbeat } from './apply-agent-activity-heartbeat';
import { getLastSentLaunchRequestForRole } from './get-last-sent-launch-request';
import { projectAgentRoleStatusReadModel } from './project-agent-role-status-read-model';
import { reconcileAgentStatusAfterStop } from './reconcile-agent-status-after-stop';
import {
  registerLegacySpawnedAgent,
  registerSpawnedAgentIfAuthorized,
} from './register-spawned-agent';
import { authorizeRoomOwnerMachine, type RoomOwnerMachineScope } from './room-owner-machine';
import { readAcknowledgedActionSeq } from './team-switch-observation';
import {
  finishTeamSwitchStop,
  shouldDropTeamSwitchObservation,
  isValidOutboxOrder,
  type LifecycleOutboxOrder,
} from './team-switch-stop';
import { transitionAgentStatus } from './transition-agent-status';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import type { agentLifecycleFactValidator } from '../../../../convex/validators/agent_lifecycle_fact';
import { applyTaskReadIntent } from '../task/apply-task-read-intent';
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
    outboxOrder?: LifecycleOutboxOrder | undefined;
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
      order: args.outboxOrder,
    })
  )
    return 'team_switch';
  return null;
}

export type AgentLifecycleFactInput = Infer<typeof agentLifecycleFactValidator>;

/**
 * Deletes an ordinary stop command row after its completion fact reconciled.
 * A stream-numbered row is deleted only by the cursor acknowledgement; deleting
 * it here before the cursor reaches its position would leave a permanent stream
 * gap.
 */
async function deleteLegacyCommandRow(
  ctx: MutationCtx,
  command: Doc<'chatroom_machineCommandInbox'>
): Promise<void> {
  if (command.seq !== undefined) return;
  await ctx.db.delete('chatroom_machineCommandInbox', command._id);
}

// fallow-ignore-next-line complexity
export async function projectAgentLifecycleFact(
  ctx: MutationCtx,
  args: {
    machineId: string;
    fact: AgentLifecycleFactInput;
    /** Authenticated owner; the room/machine scope is resolved from it. */
    actorUserId: Id<'users'>;
    /** Durable causal position from the daemon lifecycle outbox. */
    outboxOrder?: LifecycleOutboxOrder | undefined;
  }
): Promise<{
  success: true;
  skipped?: boolean | undefined;
  clearedCount?: number | undefined;
  reconciledExecutionCount?: number | undefined;
  reconciledRoleCount?: number | undefined;
  rejectionReason?: string | undefined;
}> {
  const { machineId, fact } = args;
  const outboxOrder = args.outboxOrder;

  // Owner scope is the precondition for every room-tagged fact. It is resolved
  // before membership, marker, snapshot or projection reads so a foreign or
  // absent room behaves identically. `cleared_all_pids` validates each distinct
  // room below because it has no single room.
  let scope: RoomOwnerMachineScope | null = null;
  if (fact.kind !== 'cleared_all_pids') {
    scope = await authorizeRoomOwnerMachine(ctx, {
      actorUserId: args.actorUserId,
      machineId,
      chatroomId: fact.chatroomId,
    });
    if (!scope) return { success: true, skipped: true, rejectionReason: 'not_configured' };
  }

  // Shutdown facts are handled before the switch/floor guard: they are the only
  // authority that may complete a marked stop and advance a watermark.
  if (fact.kind === 'chatroom_shutdown_complete') {
    // The owner scope was resolved above for every kind except `cleared_all_pids`.
    if (!scope) return { success: true, skipped: true, rejectionReason: 'not_configured' };
    const command = await ctx.db.get('chatroom_machineCommandInbox', fact.commandId);
    if (command && command.machineId !== machineId) {
      return { success: true, skipped: true, rejectionReason: 'command_not_found' };
    }

    // A marked stop completes only through its retained command row. The proof
    // names a marked fact even if the row is missing.
    if (command?.teamSwitchChatroomId !== undefined || fact.stopProof === 'verified-targets') {
      if (!command) {
        return { success: true, skipped: true, rejectionReason: 'command_not_found' };
      }
      // Only a delivered marked stop for the same room and machine may complete.
      if (command.status !== 'pending' && command.status !== 'processing') {
        return { success: true, skipped: true, rejectionReason: 'command_not_processing' };
      }
      // A pending row with no claim is a fresh queue entry, not evidence that a
      // daemon ever received the stop. A stream-numbered row completes only
      // after the daemon acknowledged the cursor at or past its position. A
      // legacy row keeps the claim proof: claiming increments `attemptCount`,
      // and lease recovery preserves it.
      const delivered =
        command.seq !== undefined
          ? (await readAcknowledgedActionSeq(ctx, machineId)) >= command.seq
          : (command.attemptCount ?? 0) > 0;
      if (!delivered) {
        return { success: true, skipped: true, rejectionReason: 'command_not_claimed' };
      }
      if (
        command.command.type !== 'agent.stop' ||
        command.command.chatroomId !== fact.chatroomId ||
        command.teamSwitchChatroomId !== fact.chatroomId
      ) {
        return { success: true, skipped: true, rejectionReason: 'command_mismatch' };
      }
      // A marked stop needs both the durable causal position and the executor's
      // verified-target proof. A proof-less completion (old daemon or a replayed
      // old payload) leaves the marker and every retained row untouched. The
      // stopped targets scope the completion; a legacy fact without them keeps
      // the room-scoped preflight.
      if (outboxOrder === undefined || !isValidOutboxOrder(outboxOrder))
        return { success: true, skipped: true, rejectionReason: 'missing_order' };
      if (fact.stopProof !== 'verified-targets')
        return { success: true, skipped: true, rejectionReason: 'missing_stop_proof' };
      const result = await finishTeamSwitchStop(ctx, {
        scope,
        command,
        emittedAt: fact.emittedAt,
        outboxOrder,
        ...(fact.stoppedTargets === undefined ? {} : { stoppedTargets: fact.stoppedTargets }),
      });
      return {
        success: true,
        ...(result.skipped ? { skipped: true, rejectionReason: 'stale_order' } : {}),
        ...(result.reconciledRoleCount === undefined
          ? {}
          : { reconciledRoleCount: result.reconciledRoleCount }),
      };
    }

    // An ordinary stop that carries its stopped scope reconciles from the fact,
    // so a cursor acknowledgement that deleted the command row cannot drop the
    // completion.
    if (fact.stoppedTargets !== undefined) {
      // A retained command row must be this room's stop. A completion that names
      // an unrelated row never deletes it.
      if (
        command &&
        (command.command.type !== 'agent.stop' || command.command.chatroomId !== fact.chatroomId)
      ) {
        return { success: true, skipped: true, rejectionReason: 'command_mismatch' };
      }
      const reconciled = await reconcileAgentStatusAfterStop(ctx, {
        machineId,
        scope: { chatroomId: fact.chatroomId },
        targets: fact.stoppedTargets,
        emittedAt: fact.emittedAt,
        revisionKey: fact.revisionKey,
        ...(outboxOrder === undefined ? {} : { outboxOrder }),
      });
      if (command) await deleteLegacyCommandRow(ctx, command);
      return { success: true, reconciledRoleCount: reconciled.reconciledCount };
    }

    // Legacy fact without a reported scope keeps the command-row lookup.
    if (!command) {
      return { success: true, skipped: true, rejectionReason: 'command_not_found' };
    }
    if (command.seq === undefined && command.status !== 'processing') {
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
        ...(outboxOrder === undefined ? {} : { outboxOrder }),
      });
      reconciledRoleCount = reconciled.reconciledCount;
    }
    await deleteLegacyCommandRow(ctx, command);
    return { success: true, reconciledRoleCount };
  }

  if (fact.kind !== 'cleared_all_pids') {
    const dropped = await dropReasonForObservation(ctx, {
      chatroomId: fact.chatroomId,
      role: fact.role,
      machineId,
      emittedAt: fact.emittedAt,
      outboxOrder,
    });
    if (dropped) return { success: true, skipped: true, rejectionReason: dropped };
  }

  if (fact.kind === 'activity') {
    await applyAgentActivityHeartbeat(ctx, { ...fact, machineId, outboxOrder });
    return { success: true };
  }
  if (fact.kind === 'cleared_all_pids') {
    const rows = await ctx.db
      .query('chatroom_agentRoleStatusReadModel')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .collect();
    // Validate each distinct room with the same gate. An unauthorized room is
    // skipped, and only its own rows are untouched.
    const scopes = new Map<Id<'chatroom_rooms'>, RoomOwnerMachineScope | null>();
    let clearedCount = 0;
    for (const row of rows) {
      if (!scopes.has(row.chatroomId)) {
        scopes.set(
          row.chatroomId,
          await authorizeRoomOwnerMachine(ctx, {
            actorUserId: args.actorUserId,
            machineId,
            chatroomId: row.chatroomId,
          })
        );
      }
      if (!scopes.get(row.chatroomId)) continue;
      const result = await projectAgentRoleStatusReadModel(ctx, {
        chatroomId: row.chatroomId,
        workspaceId: row.workspaceId,
        role: row.role,
        event: { status: 'offline' },
        sourceMachineId: machineId,
        sourceEventAt: fact.emittedAt,
        sourceRevisionKey: fact.revisionKey,
        sourceOutboxOrder: outboxOrder,
        clearObservedPid: true,
        observedAt: fact.emittedAt,
        skipLaunchRequestLookup: true,
      });
      // Count only PID clears that actually applied.
      if (result.applied && row.observedPid !== undefined) clearedCount++;
    }
    return { success: true, clearedCount };
  }
  if (fact.kind === 'exited') {
    const result = await agentExitedUseCase(ctx, {
      ...fact,
      machineId,
      revisionKey: fact.revisionKey,
      emittedAt: fact.emittedAt,
      outboxOrder,
    });
    // The exit fact writes the participant and read-model state only. In-flight
    // task recovery and team-switch reassignment are daemon-owned.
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
      { machineId, emittedAt: fact.emittedAt, revisionKey: fact.revisionKey, outboxOrder }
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
      sourceOutboxOrder: outboxOrder,
    });
    return {
      success: true,
      skipped: !result.applied,
      ...(!result.applied ? { rejectionReason: result.reason } : {}),
    };
  }
  if (fact.kind === 'task_read') {
    const outcome = await applyTaskReadIntent(ctx, {
      chatroomId: fact.chatroomId,
      role: fact.role,
      taskId: fact.taskId,
      expectedStatus: fact.expectedStatus,
      expectedUpdatedAt: fact.expectedUpdatedAt,
    });
    if (outcome.kind === 'skipped') {
      return { success: true, skipped: true, rejectionReason: outcome.reason };
    }
    return { success: true };
  }
  // Spawn facts reached the owner guard above; re-require the verified scope
  // without fabricating it so registration always carries authenticated scope.
  if (!scope) return { success: true, skipped: true, rejectionReason: 'not_configured' };
  const registration =
    'configuration' in fact
      ? await registerSpawnedAgentIfAuthorized(ctx, { fact, scope, outboxOrder })
      : await registerLegacySpawnedAgent(ctx, { fact, scope, outboxOrder });
  if (!registration.accepted)
    return { success: true, skipped: true, rejectionReason: registration.reason };
  return { success: true };
}
