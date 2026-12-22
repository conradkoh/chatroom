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
      const head = await backend.query(api.daemon.agentConfigInbox.getHead, {
        sessionId,
        machineId,
      });
      return typeof head === 'number' ? head : 0;
    },
    acknowledgeAgentConfigApplied: async ({ sessionId, machineId, appliedSeq }) => {
      const result = (await backend.mutation(api.daemon.agentConfigInbox.acknowledgeApplied, {
        sessionId,
        machineId,
        appliedSeq,
      })) as { processed?: number };
      return result.processed ?? 0;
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
      const result = (await backend.mutation(api.daemon.agentConfigInbox.markProcessed, {
        sessionId,
        machineId,
        eventId,
      })) as { processed?: boolean };
      return Boolean(result.processed);
    },
  };
}
