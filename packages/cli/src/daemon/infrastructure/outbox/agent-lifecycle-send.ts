// fallow-ignore-file complexity
import type { CurrentSpawnedFact } from '@workspace/backend/convex/validators/agent_lifecycle_fact.js';
import type { FunctionArgs } from 'convex/server';

import type { AgentLifecycleDeliveryResult } from './agent-lifecycle-outbox.js';
import type { LifecycleOutboxOrder } from './outbox-order.js';
import { api, type Id } from '../../../api.js';
import type { DecodedAgentLifecycleFact } from '../../domain/entities/agent-lifecycle-fact.js';
import type { DaemonSessionIdentity } from '../session-identity.js';

type ProjectAgentLifecycleFactArgs = FunctionArgs<typeof api.machines.projectAgentLifecycleFact>;
type RecordAgentActivityHeartbeatArgs = FunctionArgs<
  typeof api.machines.recordAgentActivityHeartbeat
>;
type ConvexLifecycleFact = ProjectAgentLifecycleFactArgs['fact'];

type NonActivityFact = Exclude<DecodedAgentLifecycleFact, { kind: 'activity' }>;

/**
 * Map decoded CLI lifecycle facts to Convex mutation args. Plain string IDs are
 * branded here. A current spawn's nested launch binding is branded here too:
 * the domain entity keeps plain strings, and the outbox schema validates the
 * wire shape before delivery.
 */
function toConvexLifecycleFact(fact: NonActivityFact): ConvexLifecycleFact {
  if (fact.kind === 'cleared_all_pids') return fact;
  const chatroomId = fact.chatroomId as Id<'chatroom_rooms'>;
  switch (fact.kind) {
    case 'chatroom_shutdown_complete':
      return {
        kind: 'chatroom_shutdown_complete',
        chatroomId,
        commandId: fact.commandId as Id<'chatroom_machineCommandInbox'>,
        revisionKey: fact.revisionKey,
        emittedAt: fact.emittedAt,
        ...(fact.finalizeChatroom === undefined ? {} : { finalizeChatroom: fact.finalizeChatroom }),
        ...(fact.stopProof === undefined ? {} : { stopProof: fact.stopProof }),
        ...(fact.stoppedTargets === undefined
          ? {}
          : {
              stoppedTargets: fact.stoppedTargets.map((target) => ({
                role: target.role,
                ...(target.workingDir === undefined ? {} : { workingDir: target.workingDir }),
              })),
            }),
      };
    case 'task_read':
      return {
        kind: 'task_read',
        chatroomId,
        role: fact.role,
        taskId: fact.taskId as Id<'chatroom_tasks'>,
        expectedStatus: fact.expectedStatus,
        expectedUpdatedAt: fact.expectedUpdatedAt,
        ...(fact.reason === undefined ? {} : { reason: fact.reason }),
        revisionKey: fact.revisionKey,
        emittedAt: fact.emittedAt,
      };
    case 'turn_failed':
      return {
        kind: 'turn_failed',
        chatroomId,
        role: fact.role,
        turnId: fact.turnId,
        status: fact.status,
        source: fact.source,
        revisionKey: fact.revisionKey,
        emittedAt: fact.emittedAt,
        ...(fact.taskId ? { taskId: fact.taskId as Id<'chatroom_tasks'> } : {}),
        ...(fact.harnessSessionId === undefined ? {} : { harnessSessionId: fact.harnessSessionId }),
        ...(fact.error === undefined ? {} : { error: fact.error }),
      };
    case 'exited':
      return {
        kind: 'exited',
        chatroomId,
        role: fact.role,
        pid: fact.pid,
        revisionKey: fact.revisionKey,
        emittedAt: fact.emittedAt,
        ...(fact.stopReason === undefined ? {} : { stopReason: fact.stopReason }),
        ...(fact.stopSignal === undefined ? {} : { stopSignal: fact.stopSignal }),
        ...(fact.exitCode === undefined ? {} : { exitCode: fact.exitCode }),
        ...(fact.signal === undefined ? {} : { signal: fact.signal }),
        ...(fact.agentHarness === undefined ? {} : { agentHarness: fact.agentHarness }),
      };
    case 'status':
      return {
        kind: 'status',
        chatroomId,
        role: fact.role,
        status: fact.status,
        revisionKey: fact.revisionKey,
        emittedAt: fact.emittedAt,
        ...(fact.errorSource === undefined ? {} : { errorSource: fact.errorSource }),
        ...(fact.errorCode === undefined ? {} : { errorCode: fact.errorCode }),
        ...(fact.errorMessage === undefined ? {} : { errorMessage: fact.errorMessage }),
      };
    case 'spawned': {
      if ('configuration' in fact) {
        const { configuration, reason, harnessSessionId, ...observation } = fact;
        const { model, ...launchConfiguration } = configuration;
        return {
          ...observation,
          chatroomId,
          ...(reason === undefined ? {} : { reason }),
          ...(harnessSessionId === undefined ? {} : { harnessSessionId }),
          configuration: {
            ...launchConfiguration,
            agentHarness:
              launchConfiguration.agentHarness as CurrentSpawnedFact['configuration']['agentHarness'],
            binding: {
              ...launchConfiguration.binding,
              snapshotId: launchConfiguration.binding
                .snapshotId as CurrentSpawnedFact['configuration']['binding']['snapshotId'],
              workspaceId: launchConfiguration.binding
                .workspaceId as CurrentSpawnedFact['configuration']['binding']['workspaceId'],
            },
            ...(model === undefined ? {} : { model }),
          },
        } satisfies CurrentSpawnedFact;
      }
      const base = {
        kind: 'spawned' as const,
        chatroomId,
        role: fact.role,
        pid: fact.pid,
        revisionKey: fact.revisionKey,
        emittedAt: fact.emittedAt,
        ...(fact.reason === undefined ? {} : { reason: fact.reason }),
        ...(fact.harnessSessionId === undefined ? {} : { harnessSessionId: fact.harnessSessionId }),
      };
      return { ...base, ...(fact.model === undefined ? {} : { model: fact.model }) };
    }
  }
}

/**
 * Sends one lifecycle fact. The optional order is the durable outbox position
 * materialized from the persisted queue row; it travels as a top-level mutation
 * argument so the inner fact wire shape stays unchanged.
 */
export function createAgentLifecycleSend(session: DaemonSessionIdentity) {
  return async (
    fact: DecodedAgentLifecycleFact,
    order?: LifecycleOutboxOrder | undefined
  ): Promise<AgentLifecycleDeliveryResult> => {
    const common = {
      sessionId: session.sessionId as ProjectAgentLifecycleFactArgs['sessionId'],
      machineId: session.machineId,
      ...(order === undefined ? {} : { outboxOrder: order }),
    };
    if (fact.kind === 'activity') {
      const { taskId, ...rest } = fact;
      const args = {
        ...common,
        fact: {
          ...rest,
          chatroomId: fact.chatroomId as Id<'chatroom_rooms'>,
          ...(taskId ? { taskId: taskId as Id<'chatroom_tasks'> } : {}),
        },
      } satisfies RecordAgentActivityHeartbeatArgs;
      return session.backend.mutation(api.machines.recordAgentActivityHeartbeat, args);
    }
    const args = {
      ...common,
      fact: toConvexLifecycleFact(fact),
    } satisfies ProjectAgentLifecycleFactArgs;
    return session.backend.mutation(api.machines.projectAgentLifecycleFact, args);
  };
}
