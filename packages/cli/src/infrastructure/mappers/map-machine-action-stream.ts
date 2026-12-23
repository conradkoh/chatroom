import { AGENT_TYPES } from '@workspace/backend/src/domain/entities/agent.js';
import { WorkspaceAgentConfigInboxStatus } from '@workspace/backend/src/domain/entities/chatroom-workspace-agent-config-inbox.js';
import { assignedTaskRowSchema } from '@workspace/backend/src/domain/usecase/machine/assigned-task-contract.js';
import { z } from 'zod';

import { mapAssignedTask } from './map-assigned-task-view.js';
import {
  TASK_CHANGE_ORIGINS,
  type AgentConfigStreamEntry,
  type AgentCommandStreamEntry,
  type MachineActionStreamAck,
  type MachineActionStreamEntry,
  type MachineActionStreamHead,
  type MachineActionStreamPage,
  type TaskChangeStreamEntry,
} from '../../daemon/domain/entities/machine-action-stream.js';

/**
 * Declared structure of one `chatroomWorkspaceAgentConfigInbox` row on the
 * stream. The wire shape and the static type cannot drift apart: `strictObject`
 * fails parsing on unknown fields so backend additions surface here first.
 */
const agentConfigInboxRowSchema = z.strictObject({
  _id: z.string(),
  _creationTime: z.number(),
  machineId: z.string(),
  chatroomId: z.string(),
  role: z.string(),
  agentType: z.enum(AGENT_TYPES),
  agentHarness: z.string(),
  model: z.string(),
  workingDir: z.string(),
  slotKey: z.string().optional(),
  seq: z.number().int().nonnegative().optional(),
  status: z.enum(WorkspaceAgentConfigInboxStatus),
  createdAt: z.number(),
  processedAt: z.number().optional(),
});

/** One stream entry: a row that carries its per-machine `seq` position. */
const agentConfigStreamEventSchema = agentConfigInboxRowSchema
  .extend({ seq: z.number().int().nonnegative() })
  .transform(({ _id: eventId, processedAt: _processedAt, ...rest }) => ({
    ...rest,
    eventId,
  }));

/** Opaque stream identity: the head row `_id`, or null when no head row exists. */
const streamIdSchema = z.string().min(1).nullable();

const headSchema = z.strictObject({
  streamId: streamIdSchema,
  seq: z.number().int().nonnegative(),
  acknowledgedSeq: z.number().int().nonnegative(),
});

const acknowledgeSchema = z.strictObject({
  streamId: streamIdSchema,
  acknowledgedSeq: z.number().int().nonnegative(),
});

/**
 * Wire envelope of one configuration entry. `event` stays unknown here; its
 * parser depends on `kind`, so an unknown kind fails at the boundary instead
 * of reaching the consumer.
 */
const configEntryEnvelopeSchema = z.strictObject({
  seq: z.number().int().nonnegative(),
  kind: z.literal('agent_config'),
  event: z.unknown(),
});

/** Wire payload of one start command. */
const startPayloadSchema = z.strictObject({
  type: z.literal('agent.requestStart'),
  requestId: z.string(),
  chatroomId: z.string(),
  role: z.string(),
  agentHarness: z.string(),
  model: z.string(),
  workingDir: z.string(),
  reason: z.string(),
  wantResume: z.boolean(),
});

/** Wire payload of one restart command. */
const restartPayloadSchema = z.strictObject({
  type: z.literal('agent.restart'),
  requestId: z.string(),
  chatroomId: z.string(),
  role: z.string(),
  agentHarness: z.string(),
  model: z.string(),
  workingDir: z.string(),
  correlationId: z.string(),
  wantResume: z.boolean(),
});

/** Wire payload of one task-completion command. */
const taskCompletePayloadSchema = z.strictObject({
  type: z.literal('task_complete'),
  chatroomId: z.string(),
  role: z.string(),
  taskId: z.string(),
});

/** Wire payload of one promotion command. */
const taskPromotePayloadSchema = z.strictObject({
  type: z.literal('task_promote'),
  chatroomId: z.string(),
});

/** Wire payload of one team-switch command. */
const teamSwitchPayloadSchema = z.strictObject({
  type: z.literal('team_switch'),
  chatroomId: z.string(),
  entryPointRole: z.string(),
});

/** Wire payload of one message-wake command. */
const wakePayloadSchema = z.strictObject({
  type: z.literal('agent_wake'),
  chatroomId: z.string(),
  workspaceId: z.string(),
  workingDir: z.string(),
  roles: z.array(z.string()),
});

/** Wire payload of one stop command. */
const stopPayloadSchema = z.strictObject({
  type: z.literal('agent.stop'),
  chatroomId: z.string(),
  role: z.string().optional(),
  workspaceId: z.string().optional(),
  workingDir: z.string().optional(),
  finalizeChatroom: z.boolean().optional(),
});

const commandPayloadSchema = z.discriminatedUnion('type', [
  startPayloadSchema,
  restartPayloadSchema,
  taskCompletePayloadSchema,
  taskPromotePayloadSchema,
  teamSwitchPayloadSchema,
  wakePayloadSchema,
  stopPayloadSchema,
]);

/** Wire envelope of one start, restart, task-completion, wake, or stop command entry. */
const commandEntryEnvelopeSchema = z.strictObject({
  seq: z.number().int().nonnegative(),
  kind: z.literal('agent_command'),
  commandId: z.string().min(1),
  deadline: z.number(),
  timestamp: z.number(),
  command: commandPayloadSchema,
  teamSwitchChatroomId: z.string().min(1).optional(),
});

/**
 * Wire envelope of one task ingress or transitional task change. The `op` fixes
 * whether a task row is present: an upsert carries the routable row, a delete
 * carries null.
 */
const taskChangeEntryEnvelopeSchema = z
  .strictObject({
    seq: z.number().int().nonnegative(),
    kind: z.literal('task_change'),
    chatroomId: z.string().min(1),
    taskId: z.string().min(1),
    role: z.string().min(1),
    op: z.enum(['upsert', 'delete']),
    task: assignedTaskRowSchema.nullable(),
    origin: z.enum(TASK_CHANGE_ORIGINS),
  })
  .transform((entry, ctx) => {
    if (entry.op === 'upsert') {
      if (entry.task === null) {
        ctx.addIssue({
          code: 'custom',
          path: ['task'],
          message: 'An upsert task change must carry a task row',
        });
        return z.NEVER;
      }
      return { ...entry, op: 'upsert' as const, task: entry.task };
    }
    if (entry.task !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['task'],
        message: 'A delete task change must carry a null task row',
      });
      return z.NEVER;
    }
    return { ...entry, op: 'delete' as const, task: null };
  });

const entryEnvelopeSchema = z.discriminatedUnion('kind', [
  configEntryEnvelopeSchema,
  commandEntryEnvelopeSchema,
  taskChangeEntryEnvelopeSchema,
]);

const pageSchema = z.strictObject({
  streamId: streamIdSchema,
  entries: z.array(entryEnvelopeSchema),
  hasMore: z.boolean(),
});

/** One configuration entry: the wire row plus its shared stream position. */
function toConfigEntry(entry: z.infer<typeof configEntryEnvelopeSchema>): AgentConfigStreamEntry {
  const event = agentConfigStreamEventSchema.parse(entry.event);
  if (event.seq !== entry.seq) {
    throw new Error(
      `Machine action stream entry seq ${entry.seq} does not match event seq ${event.seq}`
    );
  }
  return {
    seq: entry.seq,
    kind: entry.kind,
    event: {
      eventId: event.eventId,
      seq: event.seq,
      _creationTime: event._creationTime,
      machineId: event.machineId,
      chatroomId: event.chatroomId,
      role: event.role,
      agentType: event.agentType,
      agentHarness: event.agentHarness,
      model: event.model,
      workingDir: event.workingDir,
    },
  };
}

/** One command entry: the wire row plus its shared stream position. */
function toCommandEntry(
  entry: z.infer<typeof commandEntryEnvelopeSchema>
): AgentCommandStreamEntry {
  return {
    seq: entry.seq,
    kind: entry.kind,
    commandId: entry.commandId,
    deadline: entry.deadline,
    timestamp: entry.timestamp,
    command: entry.command,
    ...(entry.teamSwitchChatroomId === undefined
      ? {}
      : { teamSwitchChatroomId: entry.teamSwitchChatroomId }),
  };
}

/** One task change entry: the wire row plus its shared stream position. */
function toTaskChangeEntry(
  entry: z.infer<typeof taskChangeEntryEnvelopeSchema>
): TaskChangeStreamEntry {
  const base = {
    seq: entry.seq,
    kind: entry.kind,
    chatroomId: entry.chatroomId,
    taskId: entry.taskId,
    role: entry.role,
    origin: entry.origin,
  };
  return entry.op === 'delete'
    ? { ...base, op: 'delete', task: null }
    : { ...base, op: 'upsert', task: mapAssignedTask(entry.task) };
}

/** Parses the `machineActionStream.getHead` response. */
export function mapMachineActionStreamHead(raw: unknown): MachineActionStreamHead {
  return headSchema.parse(raw);
}

/** Parses the `machineActionStream.acknowledge` response. */
export function mapMachineActionStreamAck(raw: unknown): MachineActionStreamAck {
  return acknowledgeSchema.parse(raw);
}

/**
 * Parses one `machineActionStream.listAfterSeq` page. A malformed entry or an
 * unknown kind throws so the cursor stays where it is.
 */
export function mapMachineActionStreamPage(
  raw: unknown
): MachineActionStreamPage<MachineActionStreamEntry> {
  const page = pageSchema.parse(raw);
  return {
    streamId: page.streamId,
    entries: page.entries.map((entry) => {
      if (entry.kind === 'agent_config') return toConfigEntry(entry);
      if (entry.kind === 'task_change') return toTaskChangeEntry(entry);
      return toCommandEntry(entry);
    }),
    hasMore: page.hasMore,
  };
}
