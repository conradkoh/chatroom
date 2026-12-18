/**
 * Orchestrates atomic user restart: reset → spawn → await session → ready → deliver pending.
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
  type AgentRestartPhase,
} from '@workspace/backend/src/domain/usecase/agent/build-agent-restart-event.js';

import type { DaemonAgentProcessManagerServiceShape } from './daemon-services.js';
import type { AgentHarness } from './daemon-types.js';
import {
  markRestartOrchestratorInFlight,
  clearRestartOrchestratorInFlight,
} from './restart-orchestrator-in-flight.js';
import { api } from '../../api.js';
import { getErrorMessage } from '../../utils/convex-error.js';
import { isTeamAgentRole } from '../domain/entities/execution-kind.js';
import { logDaemonAuditEvent } from '../infrastructure/event-stream/daemon-event-emitter.js';
import type {
  AgentWorkManager,
  AgentProcessManagerService,
} from '../services/service-interfaces.js';

interface RestartOrchestratorEvent {
  chatroomId: string;
  role: string;
  agentHarness: string;
  model: string;
  workingDir: string;
  correlationId: string;
  wantResume: boolean;
}

export interface RestartOrchestratorSession {
  sessionId: string;
  machineId: string;
  convexUrl: string;
  logEvent: (event: Record<string, unknown>) => Promise<void>;
  backend: {
    mutation: (fn: unknown, args: Record<string, unknown>) => Promise<unknown>;
    query: (fn: unknown, args: Record<string, unknown>) => Promise<unknown>;
  };
}

interface RestartOrchestratorDeps {
  session: RestartOrchestratorSession;
  agentMgr: DaemonAgentProcessManagerServiceShape;
  runSerializedForAgent: AgentProcessManagerService['runSerializedForAgent'];
  nativeDelivery: Pick<AgentWorkManager, 'stopRole' | 'reconcileAfterAgentRestart'>;
}

async function emitPhase(
  deps: RestartOrchestratorDeps,
  event: RestartOrchestratorEvent,
  phase: AgentRestartPhase | 'completed' | 'failed',
  detail?: string
): Promise<void> {
  const now = Date.now();
  await logDaemonAuditEvent(
    deps.session.logEvent,
    buildAgentRestartPhaseEvent(
      {
        chatroomId: event.chatroomId as never,
        machineId: deps.session.machineId,
        role: event.role,
        correlationId: event.correlationId,
        phase,
        detail,
      },
      now
    )
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHarnessSessionId(
  deps: RestartOrchestratorDeps,
  event: RestartOrchestratorEvent
): Promise<string | null> {
  const initial = deps.agentMgr.getSlot(event.chatroomId, event.role, event.workingDir);
  if (initial?.harnessSessionId) {
    return initial.harnessSessionId;
  }

  const deadline = Date.now() + HARNESS_SESSION_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const slot = deps.agentMgr.getSlot(event.chatroomId, event.role, event.workingDir);
    if (slot?.harnessSessionId) {
      return slot.harnessSessionId;
    }
    await sleep(100);
  }

  return null;
}

async function forceNativeWaiting(
  deps: RestartOrchestratorDeps,
  event: RestartOrchestratorEvent
): Promise<void> {
  if (!isTeamAgentRole(event.role)) return;
  await deps.session.backend.mutation(api.participants.join, {
    sessionId: deps.session.sessionId,
    chatroomId: event.chatroomId,
    role: event.role,
    action: NATIVE_WAITING_ACTION,
  });
}

export async function runRestartOrchestrator(
  deps: RestartOrchestratorDeps,
  event: RestartOrchestratorEvent
): Promise<void> {
  const { chatroomId, role } = event;

  markRestartOrchestratorInFlight(chatroomId, role, event.correlationId);
  try {
    const startInput = {
      chatroomId,
      role,
      agentHarness: event.agentHarness as AgentHarness,
      model: event.model,
      workingDir: event.workingDir,
      reason: AgentStartReasonCode.USER_RESTART,
      wantResume: event.wantResume,
    };
    // Admission is checked before the role-scoped stop so a refusal leaves the
    // live agent running.
    const probe = await deps.runSerializedForAgent(
      { chatroomId, role, workingDir: event.workingDir },
      { timeoutMs: AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS },
      (ops, context) => ops.probeStart(startInput, context.signal)
    );
    if (!probe.ok) {
      await emitPhase(deps, event, 'failed', probe.result.error ?? 'start rejected');
      return;
    }

    await deps.nativeDelivery.stopRole({
      chatroomId,
      role,
      reason: 'user.restart',
      mode: 'explicit',
    });
    await deps.session.backend.mutation(api.daemon.agentStop.stopRole, {
      sessionId: deps.session.sessionId,
      machineId: deps.session.machineId,
      chatroomId,
      role,
    });
    await emitPhase(deps, event, 'reset');
    await emitPhase(deps, event, 'spawn');
    const spawnResult = await deps.runSerializedForAgent(
      { chatroomId, role, workingDir: event.workingDir },
      { timeoutMs: AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS },
      (ops, context) => ops.startAgent(startInput, context.signal)
    );

    if (!spawnResult.success || !spawnResult.pid) {
      await emitPhase(deps, event, 'failed', spawnResult.error ?? 'spawn failed');
      return;
    }

    await emitPhase(deps, event, 'await_session');
    const harnessSessionId = await waitForHarnessSessionId(deps, event);
    if (!harnessSessionId) {
      await deps.runSerializedForAgent(
        { chatroomId, role, workingDir: event.workingDir },
        { timeoutMs: HARNESS_SESSION_READY_TIMEOUT_MS },
        (ops, context) =>
          ops.stopAgent(
            {
              chatroomId,
              role,
              reason: AgentStartReasonCode.USER_RESTART,
              pid: spawnResult.pid,
              workingDir: event.workingDir,
            },
            context.signal
          )
      );
      await emitPhase(deps, event, 'failed', 'harnessSessionId timeout');
      return;
    }

    // A slot can expose a harness session id from a process that already exited.
    // Reporting ready, deliver and completed for a dead process shows the user a
    // successful restart while the role is offline.
    if (!deps.agentMgr.isProcessPidAlive(spawnResult.pid)) {
      // Reclaim the stale slot exactly as the session-id timeout branch does:
      // stopping the dead pid clears the persisted pid and the in-memory slot, so a
      // later native-delivery acquire cannot hand this dead pid to the injector.
      await deps.runSerializedForAgent(
        { chatroomId, role, workingDir: event.workingDir },
        { timeoutMs: HARNESS_SESSION_READY_TIMEOUT_MS },
        (ops, context) =>
          ops.stopAgent(
            {
              chatroomId,
              role,
              reason: AgentStartReasonCode.USER_RESTART,
              pid: spawnResult.pid,
              workingDir: event.workingDir,
            },
            context.signal
          )
      );
      await emitPhase(deps, event, 'failed', 'process exited before ready');
      return;
    }

    await forceNativeWaiting(deps, event);
    await emitPhase(deps, event, 'ready');

    await emitPhase(deps, event, 'deliver');
    // The restart request owns the config for this delivery pass. The agent
    // config registry is fed by a separate inbox and can still hold the config
    // the user replaced.
    const deliveredTaskIds = await deps.nativeDelivery.reconcileAfterAgentRestart({
      chatroomId,
      role,
      agentConfigOverride: {
        agentHarness: event.agentHarness,
        model: event.model,
        workingDir: event.workingDir,
      },
    });

    await emitPhase(deps, event, 'completed');
    await logDaemonAuditEvent(
      deps.session.logEvent,
      buildAgentRestartCompletedEvent(
        {
          chatroomId: event.chatroomId as never,
          machineId: deps.session.machineId,
          role: event.role,
          correlationId: event.correlationId,
          deliveredTaskIds,
        },
        Date.now()
      )
    );
  } catch (err) {
    console.warn(`[RestartOrchestrator] failed for ${role}@${chatroomId}: ${getErrorMessage(err)}`);
    await emitPhase(deps, event, 'failed', getErrorMessage(err));
  } finally {
    clearRestartOrchestratorInFlight(chatroomId, role, event.correlationId);
  }
}
