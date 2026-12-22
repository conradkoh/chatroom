import { AGENT_TYPES } from '@workspace/backend/src/domain/entities/agent.js';
import { WorkspaceAgentConfigInboxStatus } from '@workspace/backend/src/domain/entities/chatroom-workspace-agent-config-inbox.js';
import { z } from 'zod';

/**
 * Declared structure of one `chatroomWorkspaceAgentConfigInbox` row. The
 * `AgentConfigInboxEvent` type is inferred from this schema — the wire shape
 * and the static type cannot drift apart. `strictObject` fails parsing on
 * unknown fields so backend additions surface here first, not downstream.
 * `processedAt` is transport bookkeeping for processed rows and is omitted
 * from the daemon event below.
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
  seq: z.number().optional(),
  status: z.enum(WorkspaceAgentConfigInboxStatus),
  createdAt: z.number(),
  processedAt: z.number().optional(),
});

function toEvent<T extends { _id: string; processedAt?: number | undefined }>(row: T) {
  const { _id: eventId, processedAt: _processedAt, ...rest } = row;
  return { ...rest, eventId };
}

/**
 * One agent config inbox event as the daemon sees it: the row with `_id`
 * renamed to `eventId`. Rows arrive from the backend query in `seq` order —
 * consumers rely on that for stream order.
 */
const agentConfigInboxEventSchema = agentConfigInboxRowSchema.transform(toEvent);

/** A stream entry: a row that carries its per-machine `seq` position. */
const agentConfigStreamEventSchema = agentConfigInboxRowSchema
  .extend({ seq: z.number() })
  .transform(toEvent);

export type AgentConfigInboxEvent = z.infer<typeof agentConfigInboxEventSchema>;

/** One configuration stream entry that the daemon can place in `seq` order. */
export type AgentConfigStreamEvent = z.infer<typeof agentConfigStreamEventSchema>;

/**
 * Parses backend rows into events. Fails early: any row that deviates from
 * the declared structure (missing field, wrong type, unknown field) throws,
 * so a shape change on either side of the boundary surfaces at the adapter —
 * never as undefined leaking into the registry.
 */
export function mapAgentConfigInboxRows(rows: unknown): AgentConfigInboxEvent[] {
  return z.array(agentConfigInboxEventSchema).parse(rows);
}

/** Parses cursor-query rows into ordered stream events; a row without `seq` throws. */
export function mapAgentConfigStreamRows(rows: unknown): AgentConfigStreamEvent[] {
  return z.array(agentConfigStreamEventSchema).parse(rows);
}
