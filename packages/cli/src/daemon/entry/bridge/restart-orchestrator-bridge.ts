/**
 * Restart-orchestrator composition — builds the lifecycle, role-state, slot, and audit ports the
 * restart use case reads from the daemon session and the agent process manager service.
 */

import {
  AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS,
  HARNESS_SESSION_READY_TIMEOUT_MS,
} from '@workspace/backend/config/reliability.js';
import { AgentStartReasonCode } from '@workspace/backend/src/domain/entities/agent.js';
import { NATIVE_WAITING_ACTION } from '@workspace/backend/src/domain/entities/participant.js';
import {
  buildAgentRestartCompletedEvent,
  buildAgentRestartPhaseEvent,
} from '@workspace/backend/src/domain/usecase/agent/build-agent-restart-event.js';

import { api, type Id } from '../../../api.js';
import type { AgentHarness } from '../../../infrastructure/machine/types.js';
import type { NativeDeliveryPort } from '../../domain/usecase/request-restart-agent.js';
import type {
  RestartOrchestratorDeps,
  RestartOrchestratorInFlight,
  RestartStartAgentInput,
} from '../../domain/usecase/restart-orchestrator.js';
import { logDaemonAuditEvent } from '../../infrastructure/event-stream/daemon-event-emitter.js';
import type { AgentProcessManagerService } from '../../services/service-interfaces.js';
import type {
  DaemonAgentProcessManagerServiceShape,
  DaemonSessionServiceShape,
} from '../daemon-services.js';

/** Start input the serialized lifecycle operations accept: the wire reason is fixed here. */
function lifecycleStartInput(input: RestartStartAgentInput) {
  return {
    chatroomId: input.chatroomId as Id<'chatroom_rooms'>,
    role: input.role,
    agentHarness: input.agentHarness as AgentHarness,
    model: input.model,
    workingDir: input.workingDir,
    reason: AgentStartReasonCode.USER_RESTART,
    wantResume: input.wantResume,
  };
}

/** Builds the restart orchestrator ports for one daemon session. */
export function createRestartOrchestratorDeps(args: {
  session: DaemonSessionServiceShape;
  agentMgr: DaemonAgentProcessManagerServiceShape;
  runSerializedForAgent: AgentProcessManagerService['runSerializedForAgent'];
  nativeDelivery: Pick<NativeDeliveryPort, 'stopRole' | 'reconcileAfterAgentRestart'>;
  inFlight: RestartOrchestratorInFlight;
}): RestartOrchestratorDeps {
  const { session, agentMgr, runSerializedForAgent, nativeDelivery, inFlight } = args;
  const agentKey = (chatroomId: string, role: string, workingDir: string) => ({
    chatroomId,
    role,
    workingDir,
  });

  return {
    agentMgr: {
      harnessSessionId: (chatroomId, role, workingDir) =>
        agentMgr.getSlot(chatroomId, role, workingDir)?.harnessSessionId,
      isProcessPidAlive: (pid) => agentMgr.isProcessPidAlive(pid),
    },
    lifecycle: {
      probeStart: (input, { timeoutMs }) =>
        runSerializedForAgent(
          agentKey(input.chatroomId, input.role, input.workingDir),
          { timeoutMs },
          (ops, context) => ops.probeStart(lifecycleStartInput(input), context.signal)
        ),
      startAgent: (input, { timeoutMs }) =>
        runSerializedForAgent(
          agentKey(input.chatroomId, input.role, input.workingDir),
          { timeoutMs },
          (ops, context) => ops.startAgent(lifecycleStartInput(input), context.signal)
        ),
      stopAgent: (input, { timeoutMs }) =>
        runSerializedForAgent(
          agentKey(input.chatroomId, input.role, input.workingDir),
          { timeoutMs },
          (ops, context) =>
            ops.stopAgent(
              {
                chatroomId: input.chatroomId as Id<'chatroom_rooms'>,
                role: input.role,
                reason: AgentStartReasonCode.USER_RESTART,
                pid: input.pid,
                workingDir: input.workingDir,
              },
              context.signal
            )
        ),
    },
    audit: {
      phase: (input) =>
        logDaemonAuditEvent(
          session.logEvent,
          buildAgentRestartPhaseEvent(
            {
              chatroomId: input.chatroomId as never,
              machineId: session.machineId,
              role: input.role,
              correlationId: input.correlationId,
              phase: input.phase,
              detail: input.detail,
            },
            Date.now()
          )
        ),
      completed: (input) =>
        logDaemonAuditEvent(
          session.logEvent,
          buildAgentRestartCompletedEvent(
            {
              chatroomId: input.chatroomId as never,
              machineId: session.machineId,
              role: input.role,
              correlationId: input.correlationId,
              deliveredTaskIds: [...input.deliveredTaskIds],
            },
            Date.now()
          )
        ),
    },
    roleState: {
      stopRole: ({ chatroomId, role }) =>
        session.backend.mutation(api.daemon.agentStop.stopRole, {
          sessionId: session.sessionId,
          machineId: session.machineId,
          chatroomId: chatroomId as Id<'chatroom_rooms'>,
          role,
        }),
      markNativeWaiting: ({ chatroomId, role }) =>
        session.backend.mutation(api.participants.join, {
          sessionId: session.sessionId,
          chatroomId: chatroomId as Id<'chatroom_rooms'>,
          role,
          action: NATIVE_WAITING_ACTION,
        }),
    },
    nativeDelivery,
    inFlight,
    timeouts: {
      lifecycleMs: AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS,
      harnessSessionReadyMs: HARNESS_SESSION_READY_TIMEOUT_MS,
    },
  };
}
