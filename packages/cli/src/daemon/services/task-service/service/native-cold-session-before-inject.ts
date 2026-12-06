import { HARNESS_SESSION_READY_TIMEOUT_MS } from '@workspace/backend/config/reliability.js';
import {
  AgentStartReasonCode,
  AgentStopReasonEnum,
} from '@workspace/backend/src/domain/entities/agent.js';
import { taskRequestsNativeColdSession } from '@workspace/backend/src/domain/handoff/parse-session-augmentation.js';

import type { NativeInjectorDeps } from './native-task-injector.js';
import type { AgentHarness } from '../../../../infrastructure/machine/types.js';
import type { AssignedTaskWithContent } from '../../../domain/entities/assigned-task.js';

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

function coldSessionRefusalError(error: string | undefined): string {
  return error ?? 'start_rejected';
}

/**
 * Cold-restart native harness when the task requests a new session.
 *
 * Constraints:
 * - Only an existing running process with a PID can be replaced; absent, idle,
 *   spawning, and stopping slots never trigger a start.
 * - A running old session must stop successfully before starting; a failed
 *   stop never proceeds to start/inject.
 * - Spawning or stopping slots are transitions: wait for reconciliation
 *   instead of launching another operation.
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
  const agentConfig =
    deps.configurationService?.get(chatroomId, role, slot?.workingDir) ??
    (task.assignee?.type === 'ephemeral' ? task.assignee.ephemeral : undefined);
  if (!agentConfig?.model) return null;
  const { agentHarness, model, workingDir } = agentConfig;
  const slotState = slot?.state;
  if (slotState !== 'running' || slot?.pid === undefined) {
    return null;
  }
  const expectedPid = slot.pid;
  let harnessSessionId: string | null;
  try {
    harnessSessionId = await deps.runSerializedForAgent(
      { chatroomId, role },
      { timeoutMs: HARNESS_SESSION_READY_TIMEOUT_MS },
      async (ops, context) => {
        const current = deps.agentMgr.getSlot(chatroomId, role);
        if (
          deps.agentMgr.isStopRequested(chatroomId, role) ||
          !isSameRunningProcess(current, expectedPid)
        ) {
          return null;
        }

        const startInput = {
          chatroomId,
          role,
          agentHarness: agentHarness as AgentHarness,
          model,
          workingDir,
          reason: AgentStartReasonCode.PLATFORM_TASK_START_IN_NEW_SESSION,
          wantResume: false,
          // The replacement is authorized as a task-session wake; without the
          // task identity the backend refuses it whenever an assignment exists.
          taskId,
        };
        const probe = await ops.probeStart(startInput, context.signal);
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

        await ops.startAgent(startInput, context.signal);

        return waitForHarnessSessionId(deps.agentMgr, chatroomId, role, context.signal);
      }
    );
  } catch {
    return null;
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
