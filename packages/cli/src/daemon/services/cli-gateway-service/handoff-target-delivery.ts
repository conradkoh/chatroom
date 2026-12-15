import { convexIdSchema } from '@workspace/backend/src/domain/entities/_shared/convex-id.js';
import {
  activeTaskStatusSchema,
  assignedTaskAgentConfigSchema,
  assignedTaskAssigneeSchema,
  assignedTaskParticipantSchema,
} from '@workspace/backend/src/domain/usecase/machine/assigned-task-contract.js';
import type { AssignedTaskView as BackendAssignedTaskView } from '@workspace/backend/src/domain/usecase/machine/assigned-tasks-types.js';
import { CONVERSATION_MODES } from '@workspace/shared/domain/conversation-mode';
import {
  HANDOFF_WORKFLOW_PHASES,
  HANDOFF_WORKFLOW_PRESETS,
  TASK_ENVELOPE_VERSION,
  TASK_SESSION_POLICIES,
} from '@workspace/shared/domain/task-envelope';
import { z } from 'zod';

import { mapAssignedTaskView } from '../../../infrastructure/mappers/map-assigned-task-view.js';
import type { TaskDeliverySnapshot } from '../task-service/service/ports/task-delivery-snapshot.js';

/**
 * Task envelope derived from the shared contract constants, so a new mode,
 * preset, phase or session policy cannot drift from the wire check.
 */
const taskEnvelopeSchema = z.object({
  version: z.literal(TASK_ENVELOPE_VERSION),
  conversationMode: z.enum(CONVERSATION_MODES),
  sessionPolicy: z.enum(TASK_SESSION_POLICIES),
  handoffWorkflow: z.object({
    preset: z.enum(HANDOFF_WORKFLOW_PRESETS),
    phase: z.enum(HANDOFF_WORKFLOW_PHASES),
  }),
});

/**
 * Backend view of one staged task. Typed against `AssignedTaskView`, so a field
 * change on the wire contract breaks this parse at compile time instead of
 * silently staging an incomplete task.
 */
const targetDeliveryTaskSchema: z.ZodType<BackendAssignedTaskView> = z
  .object({
    taskId: convexIdSchema('chatroom_tasks'),
    chatroomId: convexIdSchema('chatroom_rooms'),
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
  })
  // The wire type declares `assignedTo` as a present-but-possibly-undefined key.
  .transform((row) => ({ ...row, assignedTo: row.assignedTo }));

const targetDeliverySchema = z.object({
  task: targetDeliveryTaskSchema,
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
