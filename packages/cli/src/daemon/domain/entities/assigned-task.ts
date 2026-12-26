import type { AgentRoleLifecycleTag } from '@workspace/shared/domain/agent-role';
import type { TaskEnvelopeV1 } from '@workspace/shared/domain/task-envelope';

export { AgentRoleLifecycleTag as TaskAssigneeType } from '@workspace/shared/domain/agent-role';

export const ACTIVE_TASK_STATUSES = ['pending', 'acknowledged', 'in_progress'] as const;
export type ActiveTaskStatus = (typeof ACTIVE_TASK_STATUSES)[number];
/** Every status a local task row can hold. A completed row stays until pruned. */
export const TASK_STATUSES = [...ACTIVE_TASK_STATUSES, 'completed'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
/** Active statuses that can wait for a native delivery. */
export type DeliverableTaskStatus = 'pending' | 'acknowledged';

/** How the daemon augments a native task injection. */
export type SessionAugmentationMode = 'none' | 'new_session';

export interface EphemeralAgentConfig {
  agentHarness: string;
  model: string;
  workingDir: string;
}

export type TaskAssignee =
  | { type: AgentRoleLifecycleTag.Permanent }
  | { type: AgentRoleLifecycleTag.Ephemeral; ephemeral: EphemeralAgentConfig };

export interface AssignedTaskAgentConfig {
  role: string;
  machineId: string;
}

export interface AssignedTaskParticipant {
  lastSeenAction: string | null;
  lastSeenAt: number | null;
}

/** Task inbox view used by the daemon task service. */
export interface AssignedTask {
  taskId: string;
  chatroomId: string;
  status: TaskStatus;
  assignedTo: string | undefined;
  updatedAt: number;
  createdAt: number;
  agentConfig: AssignedTaskAgentConfig;
  assignee?: TaskAssignee | undefined;
  participant?: AssignedTaskParticipant | undefined;
  /** Explicit native cold-restart intent projected at write time. */
  requestsNativeColdSession?: boolean | undefined;
  /** Daemon-owned timestamps carried by the projection fact. */
  acknowledgedAt?: number | undefined;
  startedAt?: number | undefined;
  completedAt?: number | undefined;
}

export function isActiveTaskStatus(value: string): value is ActiveTaskStatus {
  return ACTIVE_TASK_STATUSES.some((status) => status === value);
}

export function isDeliverableTaskStatus(status: TaskStatus): status is DeliverableTaskStatus {
  return status === 'pending' || status === 'acknowledged';
}

/** Full task view including content — for one-shot action fetches. */
export interface AssignedTaskWithContent extends AssignedTask {
  taskContent: string;
  taskEnvelope?: TaskEnvelopeV1 | undefined;
  startInNewSession?: boolean | undefined;
}

/**
 * Outcome of one authoritative task lookup for the native delivery path.
 * `missing` means the backend has no matching task for this chatroom, role,
 * and machine. `stale_revision` means the backend row moved past the expected
 * revision.
 */
export type AssignedTaskLookupResult =
  | { readonly kind: 'found'; readonly task: AssignedTaskWithContent }
  | { readonly kind: 'missing' }
  | { readonly kind: 'stale_revision' };
