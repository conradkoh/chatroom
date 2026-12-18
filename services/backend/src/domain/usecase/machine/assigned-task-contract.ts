/**
 * Zod wire contracts for daemon assigned-task views.
 *
 * Wire types are derived from these schemas (single source of truth).
 *
 * @see docs/conventions/domain-models.md
 * @see docs/design/assigned-task-contract-refactor-plan.md
 */
// fallow-ignore-file unused-export
// fallow-ignore-file unused-type

import { CONVERSATION_MODES } from '@workspace/shared/domain/conversation-mode';
import {
  HANDOFF_WORKFLOW_PHASES,
  HANDOFF_WORKFLOW_PRESETS,
  TASK_ENVELOPE_VERSION,
  TASK_SESSION_POLICIES,
} from '@workspace/shared/domain/task-envelope';
import { z } from 'zod';

import { convexIdSchema } from '../../entities/_shared/convex-id';
import { WorkspaceTaskAssigneeType } from '../../entities/chatroom-workspace-task-inbox';

export const ACTIVE_TASK_STATUSES = ['pending', 'acknowledged', 'in_progress'] as const;
export type ActiveTaskStatus = (typeof ACTIVE_TASK_STATUSES)[number];
export const activeTaskStatusSchema = z.enum(ACTIVE_TASK_STATUSES);

export const ASSIGNED_TASK_SIGNAL_TYPES = ['task', 'agent_config'] as const;
export type AssignedTaskSignalType = (typeof ASSIGNED_TASK_SIGNAL_TYPES)[number];
export const assignedTaskSignalTypeSchema = z.enum(ASSIGNED_TASK_SIGNAL_TYPES);

export const SESSION_AUGMENTATION_MODES = ['none', 'new_session'] as const;
export type SessionAugmentationMode = (typeof SESSION_AUGMENTATION_MODES)[number];
export const sessionAugmentationSchema = z.enum(SESSION_AUGMENTATION_MODES);

export const AGENT_DESIRED_STATES = ['running', 'stopped'] as const;
export type AgentDesiredState = (typeof AGENT_DESIRED_STATES)[number];
export const agentDesiredStateSchema = z.enum(AGENT_DESIRED_STATES);

export const AGENT_CIRCUIT_STATES = ['closed', 'open', 'half-open'] as const;
export type AgentCircuitState = (typeof AGENT_CIRCUIT_STATES)[number];
export const agentCircuitStateSchema = z.enum(AGENT_CIRCUIT_STATES);

export const ephemeralAgentConfigSchema = z.object({
  agentHarness: z.string(),
  model: z.string(),
  workingDir: z.string(),
});

export const assignedTaskAssigneeSchema = z.union([
  z.object({ type: z.literal(WorkspaceTaskAssigneeType.Permanent) }),
  z.object({
    type: z.literal(WorkspaceTaskAssigneeType.Ephemeral),
    ephemeral: ephemeralAgentConfigSchema,
  }),
]);

const chatroomTaskIdSchema = convexIdSchema('chatroom_tasks');
const chatroomRoomIdSchema = convexIdSchema('chatroom_rooms');

export const assignedTaskAgentConfigSchema = z.object({
  role: z.string(),
  machineId: z.string(),
});

export const assignedTaskParticipantSchema = z.object({
  lastSeenAction: z.string().nullable(),
  lastSeenAt: z.number().nullable(),
});

/** Fields required to bootstrap a daemon working row from a signal alone. */
export const assignedTaskSignalBootstrapFields = {
  taskId: chatroomTaskIdSchema,
  chatroomId: chatroomRoomIdSchema,
  role: z.string(),
  status: activeTaskStatusSchema,
  signalType: assignedTaskSignalTypeSchema,
  revisionKey: z.string(),
  machineId: z.string(),
  /** @deprecated Legacy signal field; task delivery uses agent-process config or ephemeral. */
  agentHarness: z.string(),
  createdAt: z.number(),
  /** @deprecated Legacy signal field; task delivery uses agent-process config or ephemeral. */
  workingDir: z.string().optional(),
  assignedTo: z.string().optional(),
  sessionAugmentation: sessionAugmentationSchema.optional(),
  requestsNativeColdSession: z.boolean().optional(),
} as const;

export const assignedTaskSignalSchema = z.object(assignedTaskSignalBootstrapFields);

export const assignedTaskPresenceSignalSchema = z.object({
  taskId: chatroomTaskIdSchema,
  chatroomId: chatroomRoomIdSchema,
  role: z.string(),
  lastSeenAt: z.number().nullable(),
  lastSeenAction: z.string().nullable().optional(),
  presenceUpdatedAt: z.number(),
  presenceKey: z.string(),
});

export const assignedTaskPresenceDeltaSchema = z.object({
  taskId: chatroomTaskIdSchema,
  role: z.string(),
  presenceKey: z.string(),
});

export type AssignedTaskPresenceDelta = z.infer<typeof assignedTaskPresenceDeltaSchema>;

const assignedTaskRowFields = {
  taskId: chatroomTaskIdSchema,
  chatroomId: chatroomRoomIdSchema,
  status: activeTaskStatusSchema,
  assignedTo: z.string().optional(),
  updatedAt: z.number(),
  createdAt: z.number(),
  agentConfig: assignedTaskAgentConfigSchema,
  participant: assignedTaskParticipantSchema.optional(),
  requestsNativeColdSession: z.boolean().optional(),
  assignee: assignedTaskAssigneeSchema.optional(),
} as const;

export const assignedTaskRowSchema = z.object(assignedTaskRowFields).transform((row) => ({
  ...row,
  assignedTo: row.assignedTo,
}));

/** Task envelope derived from the shared contract constants, so it cannot drift. */
const taskEnvelopeSchema = z.object({
  version: z.literal(TASK_ENVELOPE_VERSION),
  conversationMode: z.enum(CONVERSATION_MODES),
  sessionPolicy: z.enum(TASK_SESSION_POLICIES),
  handoffWorkflow: z.object({
    preset: z.enum(HANDOFF_WORKFLOW_PRESETS),
    phase: z.enum(HANDOFF_WORKFLOW_PHASES),
  }),
});

/** Full action-view wire contract, including task content. */
export const assignedTaskViewSchema = z
  .object({
    ...assignedTaskRowFields,
    taskContent: z.string(),
    taskEnvelope: taskEnvelopeSchema.optional(),
    startInNewSession: z.boolean().optional(),
  })
  .transform((row) => ({
    ...row,
    assignedTo: row.assignedTo,
  }));

export type AssignedTaskAgentConfigView = z.infer<typeof assignedTaskAgentConfigSchema>;
export type AssignedTaskParticipantView = z.infer<typeof assignedTaskParticipantSchema>;
export type AssignedTask = z.output<typeof assignedTaskRowSchema>;
export type AssignedTaskView = z.output<typeof assignedTaskViewSchema>;
export type AssignedTaskSignal = z.infer<typeof assignedTaskSignalSchema>;
export type AssignedTaskPresenceSignal = z.infer<typeof assignedTaskPresenceSignalSchema>;
export type EphemeralAgentConfig = z.infer<typeof ephemeralAgentConfigSchema>;
export function isDeliverableTaskStatus(status: ActiveTaskStatus): boolean {
  return status === 'pending' || status === 'acknowledged';
}

export function isAgentDesiredRunning(desiredState: AgentDesiredState | undefined): boolean {
  return desiredState === 'running';
}

/** Parse incremental signal wire payloads; throws ZodError on mismatch. */
export function parseAssignedTaskSignal(raw: unknown): AssignedTaskSignal {
  return assignedTaskSignalSchema.parse(raw);
}

/** Parse incremental presence wire payloads; throws ZodError on mismatch. */
// fallow-ignore-next-line complexity
export function parseAssignedTaskPresenceSignal(raw: unknown): AssignedTaskPresenceSignal {
  const full = assignedTaskPresenceSignalSchema.safeParse(raw);
  if (full.success) return full.data;

  const delta = assignedTaskPresenceDeltaSchema.safeParse(raw);
  if (delta.success) {
    const presenceUpdatedAt = Number(delta.data.presenceKey.split(':')[0]);
    const resolvedAt = Number.isFinite(presenceUpdatedAt) ? presenceUpdatedAt : 0;
    return {
      taskId: delta.data.taskId,
      chatroomId: '' as z.infer<typeof chatroomRoomIdSchema>,
      role: delta.data.role,
      lastSeenAt: resolvedAt,
      presenceUpdatedAt: resolvedAt,
      presenceKey: delta.data.presenceKey,
    };
  }
  return assignedTaskPresenceSignalSchema.parse(raw);
}

/** Parse one assigned-task action view; throws ZodError on mismatch. */
export function parseAssignedTaskView(raw: unknown): AssignedTaskView {
  return assignedTaskViewSchema.parse(raw);
}

/** Parse one assigned-task row; throws ZodError on mismatch. */
function parseAssignedTaskRow(raw: unknown): AssignedTask {
  return assignedTaskRowSchema.parse(raw);
}

/** Parse an assigned-task row list; throws on non-array or invalid rows. */
export function parseAssignedTaskRows(raw: unknown): AssignedTask[] {
  if (!Array.isArray(raw)) {
    throw new Error('Expected hydrate tasks array');
  }
  return raw.map((row) => parseAssignedTaskRow(row));
}
