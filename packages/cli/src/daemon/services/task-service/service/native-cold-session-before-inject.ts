import {
  AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS,
  HARNESS_SESSION_READY_TIMEOUT_MS,
} from '@workspace/backend/config/reliability.js';
import {
  DaemonStartReasonCode,
  AgentStartReasonCode,
  AgentStopReasonEnum,
} from '@workspace/backend/src/domain/entities/agent.js';
import { taskRequestsNativeColdSession } from '@workspace/backend/src/domain/handoff/parse-session-augmentation.js';

import type { NativeInjectorDeps } from './native-task-injector.js';
import type { AgentHarness } from '../../../../infrastructure/machine/types.js';
import type { AssignedTaskWithContent } from '../../../domain/entities/assigned-task.js';
import type { AgentProcessSlotView } from '../../agent-process-contracts.js';

// fallow-ignore-next-line complexity
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// fallow-ignore-next-line complexity
async function waitForHarnessSessionId(
  agentMgr: NativeInjectorDeps['agentMgr'],
  chatroomId: string,
  role: string,
  signal: AbortSignal
): Promise<string | null> {
  const deadline = Date.now() + HARNESS_SESSION_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (signal.aborted) throw signal.reason ?? new Error('Agent operation cancelled');
    const id = agentMgr.getSlot(chatroomId, role)?.harnessSessionId;
    if (id) return id;
    await sleep(100);
  }
  return null;
}

function isSameRunningProcess(
  slot: ReturnType<NativeInjectorDeps['agentMgr']['getSlot']>,
  expectedPid: number
): slot is NonNullable<typeof slot> {
  return slot?.state === 'running' && slot.pid !== undefined && slot.pid === expectedPid;
}

/**
 * A native harness defers its first turn until a prompt arrives, so a live
 * session that has served no turn holds no conversation history. A new-session
 * request is then already satisfied without a stop and start. An unobserved
 * freshness keeps the replacement.
 */
function freshHarnessSessionId(slot: AgentProcessSlotView): string | null {
  if (slot.hasServedTurn !== false || !slot.harnessSessionId) return null;
  return slot.harnessSessionId;
}

function coldSessionRefusalError(error: string | undefined): string {
  return error ?? 'start_rejected';
}

/**
 * Cold-restart native harness when the task requests a new session.
 *
 * Constraints:
 * - Only an existing running process with a PID can be replaced; absent, idle,
 *   spawning, and stopping slots never trigger a start.
 * - A live session that has served no turn is already fresh: reuse it and skip
 *   the stop and start.
 * - A running old session must stop successfully before starting; a failed
 *   stop never proceeds to start/inject.
 * - Spawning or stopping slots are transitions: wait for reconciliation
 *   instead of launching another operation.
 * - The replacement starts as `daemon.respawn`: the post-stop authorization must
 *   not re-apply the stale-task policy that the stop itself invalidated.
 */
// fallow-ignore-next-line complexity
export async function ensureColdSessionBeforeNativeInject(
  task: AssignedTaskWithContent,
  deps: NativeInjectorDeps
): Promise<string | null> {
  if (
    !taskRequestsNativeColdSession({
      content: task.taskContent ?? '',
      taskEnvelope: task.taskEnvelope,
      startInNewSession: task.startInNewSession,
    })
  ) {
    return null;
  }

  const { chatroomId, agentConfig: taskAgentConfig, taskId } = task;
  const { role } = taskAgentConfig;

  if (deps.agentMgr.isStopRequested(chatroomId, role)) return null;
  const slot = deps.agentMgr.getSlot(chatroomId, role);
  const registryConfig =
    deps.agentConfigOverride ?? deps.configurationService?.get(chatroomId, role, slot?.workingDir);
  const agentConfig =
    task.assignee?.type === 'ephemeral'
      ? {
          ...(registryConfig ?? task.assignee.ephemeral),
          agentHarness: task.assignee.ephemeral.agentHarness,
          model: task.assignee.ephemeral.model,
        }
      : registryConfig;
  if (!agentConfig?.model) return null;
  const { agentHarness, model, workingDir } = agentConfig;
  const slotState = slot?.state;
  if (slotState !== 'running' || slot?.pid === undefined) {
    return null;
  }
  const expectedPid = slot.pid;
  const freshSessionId = freshHarnessSessionId(slot);
  let harnessSessionId: string | null;
  if (freshSessionId) {
    console.log(
      `[NativeDelivery] cold-session already fresh for ${role}@${chatroomId} task=${taskId}`
    );
    harnessSessionId = freshSessionId;
  } else {
    try {
      harnessSessionId = await deps.runSerializedForAgent(
        { chatroomId, role },
        // The operation is compound: it probes, stops, starts and waits. Every
        // other compound stop + start in the daemon uses the lifecycle budget.
        // The session-ready wait keeps its own short bound inside the callback.
        { timeoutMs: AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS },
        async (ops, context) => {
          const current = deps.agentMgr.getSlot(chatroomId, role);
          if (
            deps.agentMgr.isStopRequested(chatroomId, role) ||
            !isSameRunningProcess(current, expectedPid)
          ) {
            return null;
          }

          // The replacement is admitted as a daemon respawn. A task-session start
          // is refused as a stale task after the stop: the stop removes the live
          // worker that satisfied the probe.
          const replacementInput = {
            chatroomId,
            role,
            agentHarness: agentHarness as AgentHarness,
            model,
            workingDir,
            reason: DaemonStartReasonCode.RESPAWN,
            wantResume: false,
          };
          // The probe keeps the task-session intent and the task identity, so the
          // backend still validates the task before the destructive stop.
          const probeStartInput = {
            ...replacementInput,
            reason: AgentStartReasonCode.PLATFORM_TASK_START_IN_NEW_SESSION,
            taskId,
          };
          const probe = await ops.probeStart(probeStartInput, context.signal);
          if (!probe.ok) {
            console.warn(
              `[NativeDelivery] cold-session replacement refused for ${role}@${chatroomId} task=${taskId}: ${coldSessionRefusalError(probe.result.error)}`
            );
            return null;
          }

          await ops.stopAgent(
            {
              chatroomId,
              role,
              reason: AgentStopReasonEnum['platform.task_start_in_new_session'],
              pid: expectedPid,
              workingDir,
            },
            context.signal
          );

          await ops.startAgent(replacementInput, context.signal);

          return waitForHarnessSessionId(deps.agentMgr, chatroomId, role, context.signal);
        }
      );
    } catch {
      return null;
    }
  }
  if (!harnessSessionId) return null;

  await deps.taskGateway.joinWaitingParticipant({
    sessionId: deps.sessionId,
    chatroomId,
    role,
    taskId,
  });

  await deps.audit.emit({
    type: 'agent.sessionAugmented',
    chatroomId,
    role,
    machineId: deps.machineId,
    taskId,
    mode: 'new_session',
    newSessionStarted: true,
    harnessSessionId,
  });
  await deps.taskGateway.recordSessionAugmentation({
    sessionId: deps.sessionId,
    machineId: deps.machineId,
    chatroomId,
    role,
    taskId,
    mode: 'new_session',
    newSessionStarted: true,
    harnessSessionId,
  });

  return harnessSessionId;
}
