import { z } from 'zod';

import { api } from '../../../../../api.js';
import {
  mapAgentConfigInboxRows,
  type AgentConfigInboxEvent,
} from '../../../../../infrastructure/mappers/map-agent-config-inbox-rows.js';

/**
 * Transport-agnostic backend handle — matches how the task-delivery gateway
 * receives Convex access, keeping this service testable without a client.
 */
type Backend = {
  mutation: (fn: unknown, args: Record<string, unknown>) => Promise<unknown>;
  query: (fn: unknown, args: Record<string, unknown>) => Promise<unknown>;
};

/** Wire contract for `daemon.agentConfigInbox.markProcessed`. */
const processedFlagResponseSchema = z.object({ processed: z.boolean() });

/** Parses one backend response once; an unexpected shape fails with a clear message. */
function parseResponse<T>(schema: z.ZodType<T>, raw: unknown, label: string): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid ${label} payload: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

/**
 * Legacy inbox port for the configuration service. The stream cursor lives in
 * `api.daemon.machineActionStream`; these reads seed pre-`seq` rows on a first
 * boot and clear their pending marks.
 */
export interface AgentConfigGateway {
  /** Pending rows; read only to seed pre-`seq` rows on a first boot. */
  listPendingAgentConfigEvents(args: {
    sessionId: string;
    machineId: string;
  }): Promise<readonly AgentConfigInboxEvent[]>;
  /** Newest processed row per workspace slot; read only to seed pre-`seq` rows on a first boot. */
  listLatestAgentConfigEvents(args: {
    sessionId: string;
    machineId: string;
  }): Promise<readonly AgentConfigInboxEvent[]>;
  /** Returns false when the event was already processed or belongs to another machine. */
  markAgentConfigEventProcessed(args: {
    sessionId: string;
    machineId: string;
    eventId: string;
  }): Promise<boolean>;
}

export function createConvexAgentConfigGateway(backend: Backend): AgentConfigGateway {
  return {
    listPendingAgentConfigEvents: async ({ sessionId, machineId }) => {
      const rows = await backend.query(api.daemon.agentConfigInbox.listPending, {
        sessionId,
        machineId,
      });
      return mapAgentConfigInboxRows(rows);
    },
    listLatestAgentConfigEvents: async ({ sessionId, machineId }) => {
      const rows = await backend.query(api.daemon.agentConfigInbox.listLatest, {
        sessionId,
        machineId,
      });
      return mapAgentConfigInboxRows(rows);
    },
    markAgentConfigEventProcessed: async ({ sessionId, machineId, eventId }) => {
      const raw = await backend.mutation(api.daemon.agentConfigInbox.markProcessed, {
        sessionId,
        machineId,
        eventId,
      });
      return parseResponse(
        processedFlagResponseSchema,
        raw,
        'daemon.agentConfigInbox.markProcessed'
      ).processed;
    },
  };
}
