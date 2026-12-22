import { z } from 'zod';

import { api } from '../../../../../api.js';
import {
  mapAgentConfigInboxRows,
  mapAgentConfigStreamRows,
  type AgentConfigInboxEvent,
  type AgentConfigStreamEvent,
} from '../../../../../infrastructure/mappers/map-agent-config-inbox-rows.js';

/**
 * Transport-agnostic backend handle — matches how the task-delivery gateway
 * receives Convex access, keeping this service testable without a client.
 */
type Backend = {
  mutation: (fn: unknown, args: Record<string, unknown>) => Promise<unknown>;
  query: (fn: unknown, args: Record<string, unknown>) => Promise<unknown>;
};

/** Wire contract for `daemon.agentConfigInbox.getHead`: the last allocated `seq`, or 0. */
const headSeqResponseSchema = z.number().int().nonnegative();

/** Wire contracts for the cursor and legacy acknowledgements. */
const processedCountResponseSchema = z.object({ processed: z.number().int().nonnegative() });
const processedFlagResponseSchema = z.object({ processed: z.boolean() });

/** Parses one backend response once; an unexpected shape fails with a clear message. */
function parseResponse<T>(schema: z.ZodType<T>, raw: unknown, label: string): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid ${label} payload: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

/** Inbox read side for the configuration service (`api.daemon.agentConfigInbox`). */
export interface AgentConfigGateway {
  /** Entries after the applied cursor, in `seq` order. */
  listAgentConfigEventsAfterSeq(args: {
    sessionId: string;
    machineId: string;
    afterSeq: number;
  }): Promise<readonly AgentConfigStreamEvent[]>;
  /** Per-machine stream head: the last allocated `seq`, or 0 when there is none. */
  getAgentConfigHeadSeq(args: { sessionId: string; machineId: string }): Promise<number>;
  /** Marks every pending entry at or below the applied cursor processed. */
  acknowledgeAgentConfigApplied(args: {
    sessionId: string;
    machineId: string;
    appliedSeq: number;
  }): Promise<number>;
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
    listAgentConfigEventsAfterSeq: async ({ sessionId, machineId, afterSeq }) => {
      const rows = await backend.query(api.daemon.agentConfigInbox.listAfterSeq, {
        sessionId,
        machineId,
        afterSeq,
      });
      return mapAgentConfigStreamRows(rows);
    },
    getAgentConfigHeadSeq: async ({ sessionId, machineId }) => {
      const raw = await backend.query(api.daemon.agentConfigInbox.getHead, {
        sessionId,
        machineId,
      });
      return parseResponse(headSeqResponseSchema, raw, 'daemon.agentConfigInbox.getHead');
    },
    acknowledgeAgentConfigApplied: async ({ sessionId, machineId, appliedSeq }) => {
      const raw = await backend.mutation(api.daemon.agentConfigInbox.acknowledgeApplied, {
        sessionId,
        machineId,
        appliedSeq,
      });
      return parseResponse(
        processedCountResponseSchema,
        raw,
        'daemon.agentConfigInbox.acknowledgeApplied'
      ).processed;
    },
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
