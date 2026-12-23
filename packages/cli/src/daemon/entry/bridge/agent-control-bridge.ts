import type { AgentStartReason } from '@workspace/backend/src/domain/entities/agent.js';
import { isAgentStartReason } from '@workspace/backend/src/domain/entities/agent.js';

import { createRestartOrchestratorDeps } from './restart-orchestrator-bridge.js';
import { api } from '../../../api.js';
import type { Id } from '../../../api.js';
import { buildAgentStatusFact } from '../../domain/entities/agent-lifecycle-fact.js';
import type { NativeDeliveryPort } from '../../domain/usecase/request-restart-agent.js';
import type {
  RequestStartAgentDeps,
  RequestStartAgentEvent,
  RequestStartAgentSlotPort,
} from '../../domain/usecase/request-start-agent.js';
import type { RestartAgentDeps } from '../../domain/usecase/restart-agent.js';
import { runRestartOrchestrator } from '../../domain/usecase/restart-orchestrator.js';
import type { RestartOrchestratorInFlight } from '../../domain/usecase/restart-orchestrator.js';
import type { StartAgentDeps } from '../../domain/usecase/start-agent.js';
import { logDaemonAuditEvent } from '../../infrastructure/event-stream/daemon-event-emitter.js';
import type { AgentProcessManagerService } from '../../services/service-interfaces.js';
import type {
  DaemonAgentProcessManagerServiceShape,
  DaemonSessionServiceShape,
} from '../daemon-services.js';
import type { AgentHarness } from '../daemon-types.js';

export function createStartAgentDeps(
  session: DaemonSessionServiceShape,
  processManagerService: AgentProcessManagerService
): StartAgentDeps {
  return {
    agentProcessManager: {
      startAgent: async (args) => {
        await processManagerService.startAgent({
          chatroomId: args.chatroomId as Id<'chatroom_rooms'>,
          role: args.role,
          agentHarness: args.agentHarness as AgentHarness,
          model: args.model,
          workingDir: args.workingDir,
          reason: args.reason,
          wantResume: args.wantResume,
        });
      },
    },
    session: {
      sessionId: session.sessionId,
      machineId: session.machineId,
      hostname: session.config?.hostname ?? 'unknown',
      emitAgentStartFailed: async (args) => {
        try {
          // Second producer of `agent.startFailed`. Unlike the audit-only
          // `AgentProcessManager.emitStartRefused`, this one also enqueues a
          // status: 'error' fact. A refused admission must never do that, because
          // a live agent must keep its current status.
          await logDaemonAuditEvent(session.logEvent, {
            type: 'agent.startFailed',
            chatroomId: args.chatroomId,
            role: args.role,
            machineId: session.machineId,
            error: args.error,
          });
          if (session.lifecycleOutbox) {
            await session.lifecycleOutbox.enqueue(
              buildAgentStatusFact({
                chatroomId: args.chatroomId,
                role: args.role,
                status: 'error',
                errorSource: 'configuration',
                errorCode: 'agent.startFailed',
                errorMessage: args.error,
              })
            );
          }
        } catch (err) {
          console.log(`   ⚠️  Failed to emit startFailed event: ${(err as Error).message}`);
        }
      },
      registerWorkspace: async (args) => {
        try {
          await session.backend.mutation(api.workspaces.registerWorkspace, {
            sessionId: session.sessionId,
            machineId: session.machineId,
            chatroomId: args.chatroomId as Id<'chatroom_rooms'>,
            workingDir: args.workingDir,
            hostname: session.config?.hostname ?? 'unknown',
            registeredBy: args.registeredBy,
          });
        } catch (err) {
          console.warn(`[daemon] ⚠️ Failed to register workspace: ${(err as Error).message}`);
        }
      },
    },
  };
}

/** Local slot and restart ports the start handler decides from. */
export interface RequestStartAgentLocalPorts {
  slot: RequestStartAgentSlotPort;
  /** Restarts one running slot from the requested configuration. */
  restart: (event: RequestStartAgentEvent) => Promise<void>;
}

/**
 * Builds the start command ports. The wire reason guard stays on the backend vocabulary,
 * so the adapter supplies it. The daemon decides no-op, start, or restart from its local slot.
 */
export function createRequestStartAgentDeps(
  session: DaemonSessionServiceShape,
  processManagerService: AgentProcessManagerService,
  local: RequestStartAgentLocalPorts
): RequestStartAgentDeps {
  return {
    ...createStartAgentDeps(session, processManagerService),
    slot: local.slot,
    restart: local.restart,
    isValidStartReason: (reason: string): reason is AgentStartReason => isAgentStartReason(reason),
  };
}

export function createRestartAgentDeps(
  agentMgr: DaemonAgentProcessManagerServiceShape,
  session: DaemonSessionServiceShape,
  processManagerService: AgentProcessManagerService,
  nativeDelivery: NativeDeliveryPort,
  inFlight: RestartOrchestratorInFlight
): RestartAgentDeps {
  return {
    restartOrchestrator: {
      runRestart: async (input) =>
        runRestartOrchestrator(
          createRestartOrchestratorDeps({
            session,
            agentMgr,
            runSerializedForAgent: processManagerService.runSerializedForAgent,
            nativeDelivery,
            inFlight,
          }),
          {
            chatroomId: input.chatroomId as Id<'chatroom_rooms'>,
            role: input.role,
            agentHarness: input.agentHarness,
            model: input.model,
            workingDir: input.workingDir,
            correlationId: input.correlationId,
            wantResume: input.wantResume,
          }
        ),
    },
  };
}
