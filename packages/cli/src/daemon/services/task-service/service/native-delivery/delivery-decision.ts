import {
  type AssignedTask,
  isDeliverableTaskStatus,
} from '../../../../domain/entities/assigned-task.js';
import type { DeliveryBlockReason } from '../../../../domain/usecase/native-delivery-reason.js';
import type {
  AgentConfigEntry,
  AgentConfigState,
} from '../../../chatroom-workspace-configuration-service/index.js';

export type { DeliveryBlockReason } from '../../../../domain/usecase/native-delivery-reason.js';

export type DeliveryDecision =
  | { kind: 'idle'; reason: 'no_deliverable_task' | 'not_assigned' }
  | {
      kind: 'waiting';
      reason: 'config_sync_lag' | 'agent_not_ready';
      taskId: string;
    }
  | {
      kind: 'failed';
      reason:
        'unsupported_harness' | 'no_agent_config' | 'task_not_deliverable' | 'assigned_elsewhere';
      taskId: string;
    }
  | { kind: 'deliver'; taskId: string }
  | {
      kind: 'deduplicated';
      reason: 'task_state_active' | 'redelivery_exhausted';
      taskId: string;
    };

export type DeliveryDecisionContext = {
  role: string;
  activeTaskId: string | undefined;
  /** Configuration resolved from ChatroomWorkspaceConfigurationService. */
  agentConfig: AgentConfigEntry | undefined;
  /**
   * Configuration state at the applied prefix. `absent` means known-absent:
   * the sync cursor reached the stream head and no configuration covers the slot.
   * `syncing` means the cursor is still behind the head: a wait, not a failure.
   */
  configState: AgentConfigState;
  isNativeHarness: (harness: string) => boolean;
  explainNativeDeliveryBlock: (task: AssignedTask) => DeliveryBlockReason | null;
  /** Plan V2: tasks whose consecutive turn-end redelivery cap is reached are skipped. */
  isRedeliveryExhausted: (taskId: string) => boolean;
};

function taskSort(a: AssignedTask, b: AssignedTask): number {
  const pendingOrder = Number(b.status === 'pending') - Number(a.status === 'pending');
  return pendingOrder || a.createdAt - b.createdAt;
}

/** The next deliverable task for a role: pending first, then oldest first. */
export function selectNextDeliverableTask(
  tasks: readonly AssignedTask[],
  role: string
): AssignedTask | undefined {
  return [...tasks]
    .filter((candidate) => candidate.agentConfig.role.toLowerCase() === role.toLowerCase())
    .sort(taskSort)
    .find((candidate) => isDeliverableTaskStatus(candidate.status));
}

/**
 * Evaluates task-domain delivery policy. Agent-process slot state is owned by
 * acquireNativeDeliverySlot and is intentionally absent from this context.
 */
// fallow-ignore-next-line complexity
export function decideNextDelivery(
  tasks: readonly AssignedTask[],
  context: DeliveryDecisionContext
): DeliveryDecision {
  const task = selectNextDeliverableTask(tasks, context.role);

  if (!task) {
    return { kind: 'idle', reason: tasks.length > 0 ? 'not_assigned' : 'no_deliverable_task' };
  }
  if (context.activeTaskId === task.taskId) {
    return { kind: 'deduplicated', taskId: task.taskId, reason: 'task_state_active' };
  }
  if (
    task.status === 'acknowledged' &&
    task.assignedTo?.toLowerCase() !== context.role.toLowerCase()
  ) {
    return { kind: 'failed', taskId: task.taskId, reason: 'assigned_elsewhere' };
  }

  if (context.configState === 'absent') {
    return { kind: 'failed', taskId: task.taskId, reason: 'no_agent_config' };
  }
  if (context.configState === 'syncing' || !context.agentConfig) {
    return { kind: 'waiting', taskId: task.taskId, reason: 'config_sync_lag' };
  }
  if (!context.isNativeHarness(context.agentConfig.agentHarness)) {
    return { kind: 'failed', taskId: task.taskId, reason: 'unsupported_harness' };
  }

  if (context.isRedeliveryExhausted(task.taskId)) {
    return { kind: 'deduplicated', reason: 'redelivery_exhausted', taskId: task.taskId };
  }

  const blockReason = context.explainNativeDeliveryBlock(task);
  if (blockReason === 'acknowledged_wrong_role') {
    return { kind: 'failed', taskId: task.taskId, reason: 'assigned_elsewhere' };
  }

  return { kind: 'deliver', taskId: task.taskId };
}
