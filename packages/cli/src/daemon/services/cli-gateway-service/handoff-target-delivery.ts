import {
  activeTaskStatusSchema,
  assignedTaskAgentConfigSchema,
  assignedTaskAssigneeSchema,
  assignedTaskParticipantSchema,
} from '@workspace/backend/src/domain/usecase/machine/assigned-task-contract.js';
import type { AssignedTaskView as BackendAssignedTaskView } from '@workspace/backend/src/domain/usecase/machine/assigned-tasks-types.js';
import { z } from 'zod';

import { mapAssignedTaskView } from '../../../infrastructure/mappers/map-assigned-task-view.js';
import type { TaskDeliverySnapshot } from '../task-service/service/ports/task-delivery-snapshot.js';

const taskEnvelopeSchema = z.object({
  version: z.literal(1),
  conversationMode: z.enum(['chat', 'code']),
  sessionPolicy: z.enum(['continue', 'new']),
  handoffWorkflow: z.object({
    preset: z.enum(['direct', 'team']),
    phase: z.enum(['entry', 'implementation', 'delivery']),
  }),
});

const targetDeliverySchema = z.object({
  task: z.object({
    taskId: z.string().min(1),
    chatroomId: z.string().min(1),
    status: activeTaskStatusSchema,
    assignedTo: z.string().optional(),
    updatedAt: z.number(),
    createdAt: z.number(),
    agentConfig: assignedTaskAgentConfigSchema,
    assignee: assignedTaskAssigneeSchema.optional(),
    participant: assignedTaskParticipantSchema.optional(),
    requestsNativeColdSession: z.boolean().optional(),
    taskContent: z.string(),
    taskEnvelope: taskEnvelopeSchema.optional(),
    startInNewSession: z.boolean().optional(),
  }),
  prompt: z.object({
    fullCliOutput: z.string(),
    promptRecord: z.object({ messageId: z.string().min(1) }).optional(),
  }),
});

export interface ValidatedTargetDelivery {
  readonly chatroomId: string;
  readonly role: string;
  readonly taskId: string;
  readonly snapshot: TaskDeliverySnapshot;
}

function normalizeRole(role: string): string {
  return role.trim().toLowerCase();
}

function matchesExpectedTaskId(taskId: string, expectedTaskId: string | null | undefined): boolean {
  if (expectedTaskId === null) return false;
  if (expectedTaskId === undefined) return true;
  return typeof expectedTaskId === 'string' && taskId === expectedTaskId;
}

// fallow-ignore-next-line complexity
function matchesLocalOwnership(
  task: {
    chatroomId: string;
    assignedTo?: string | undefined;
    agentConfig: { role: string; machineId: string };
  },
  expected: { chatroomId: string; targetRole: string; machineId: string }
): boolean {
  if (task.chatroomId !== expected.chatroomId) return false;
  if (task.agentConfig.machineId !== expected.machineId) return false;
  if (normalizeRole(task.agentConfig.role) !== normalizeRole(expected.targetRole)) return false;
  if (
    task.assignedTo !== undefined &&
    normalizeRole(task.assignedTo) !== normalizeRole(expected.targetRole)
  ) {
    return false;
  }
  return true;
}

/**
 * Validates and normalizes the additive `targetDelivery` payload against the
 * local daemon's ownership. Returns undefined on any mismatch so the gateway
 * falls back to the existing Convex query path.
 */
// fallow-ignore-next-line complexity
export function validateTargetDelivery(
  raw: unknown,
  expected: {
    chatroomId: string;
    targetRole: string;
    machineId: string;
    expectedTaskId?: string | null | undefined;
  },
  now: () => number = Date.now
): ValidatedTargetDelivery | undefined {
  const parsed = targetDeliverySchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const { task, prompt } = parsed.data;
  if (!matchesExpectedTaskId(task.taskId, expected.expectedTaskId)) return undefined;
  if (!matchesLocalOwnership(task, expected)) return undefined;

  return {
    chatroomId: task.chatroomId,
    role: normalizeRole(expected.targetRole),
    taskId: task.taskId,
    snapshot: {
      task: mapAssignedTaskView(task as unknown as BackendAssignedTaskView),
      prompt: {
        fullCliOutput: prompt.fullCliOutput,
        ...(prompt.promptRecord !== undefined ? { promptRecord: prompt.promptRecord } : {}),
      },
      stagedAt: now(),
    },
  };
}
