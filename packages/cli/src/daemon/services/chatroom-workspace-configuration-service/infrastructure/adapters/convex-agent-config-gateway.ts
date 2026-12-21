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

/** Inbox read side for the configuration service (`api.daemon.agentConfigInbox`). */
export interface AgentConfigGateway {
  listPendingAgentConfigEvents(args: {
    sessionId: string;
    machineId: string;
  }): Promise<readonly AgentConfigInboxEvent[]>;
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
      const result = (await backend.mutation(api.daemon.agentConfigInbox.markProcessed, {
        sessionId,
        machineId,
        eventId,
      })) as { processed?: boolean };
      return Boolean(result.processed);
    },
  };
}
