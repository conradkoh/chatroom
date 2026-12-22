import { z } from 'zod';

import { agentConfigStreamEventSchema } from './map-agent-config-inbox-rows.js';
import type {
  AgentConfigStreamEntry,
  MachineActionStreamAck,
  MachineActionStreamEntry,
  MachineActionStreamHead,
  MachineActionStreamPage,
} from '../../daemon/domain/entities/machine-action-stream.js';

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
 * Wire envelope of one stream entry. `event` stays unknown here; its parser
 * depends on `kind`, so an unknown kind fails at the boundary instead of
 * reaching the consumer.
 */
const entryEnvelopeSchema = z.strictObject({
  seq: z.number().int().nonnegative(),
  kind: z.literal('agent_config'),
  event: z.unknown(),
});

const pageSchema = z.strictObject({
  streamId: streamIdSchema,
  entries: z.array(entryEnvelopeSchema),
  hasMore: z.boolean(),
});

/** One configuration entry: the wire row plus its shared stream position. */
function toConfigEntry(entry: z.infer<typeof entryEnvelopeSchema>): AgentConfigStreamEntry {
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
    entries: page.entries.map(toConfigEntry),
    hasMore: page.hasMore,
  };
}
