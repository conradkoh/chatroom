import { assignedTaskViewSchema } from '@workspace/backend/src/domain/usecase/machine/assigned-task-contract.js';
import { z } from 'zod';

import { mapAssignedTaskView } from '../../../../infrastructure/mappers/map-assigned-task-view.js';
import type { TaskDeliverySnapshot } from '../../service-interfaces.js';

const targetDeliverySchema = z.object({
  task: assignedTaskViewSchema,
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
    /** The task id the backend reported; `null` means the handoff created no task. */
    expectedTaskId: string | null;
  },
  now: () => number = Date.now
): ValidatedTargetDelivery | undefined {
  const parsed = targetDeliverySchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const { task, prompt } = parsed.data;
  if (task.taskId !== expected.expectedTaskId) return undefined;
  if (!matchesLocalOwnership(task, expected)) return undefined;

  return {
    chatroomId: task.chatroomId,
    role: normalizeRole(expected.targetRole),
    taskId: task.taskId,
    snapshot: {
      task: mapAssignedTaskView(task),
      prompt: {
        fullCliOutput: prompt.fullCliOutput,
        ...(prompt.promptRecord !== undefined ? { promptRecord: prompt.promptRecord } : {}),
      },
      stagedAt: now(),
    },
  };
}
