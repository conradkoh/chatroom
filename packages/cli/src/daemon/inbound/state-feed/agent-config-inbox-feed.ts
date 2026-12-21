// Each state feed spells out its own channel, snapshot gate, and watch: the inbound rules
// forbid hiding that wiring in shared code (see inbound/README.md).
// fallow-ignore-file code-duplication
import type { SessionId } from 'convex-helpers/server/sessions';

import { api } from '../../../api.js';
import {
  mapAgentConfigInboxRows,
  type AgentConfigInboxEvent,
} from '../../../infrastructure/mappers/map-agent-config-inbox-rows.js';
import type { InboundSourceDeps, InboundSourceHandle, StateFeedHandler } from '../contract.js';
import {
  startConvexSubscription,
  type ConvexSubscriptionDef,
} from '../core/convex-subscription.js';
import { createNotificationChannel } from '../core/notification-channel.js';
import type { Unsubscribe } from '../core/types.js';

/** One accepted snapshot of pending rows from `api.daemon.agentConfigInbox.listPending`. */
export type AgentConfigInboxFeedNotification = {
  readonly kind: 'snapshot';
  readonly events: readonly AgentConfigInboxEvent[];
};

/**
 * Service-facing port of the agent-config inbox feed. The first listener starts the Convex
 * watch and the last unsubscribe stops it. No listener backfill exists.
 */
export interface AgentConfigInboxFeed {
  subscribe(listener: StateFeedHandler<AgentConfigInboxFeedNotification>): Unsubscribe;
}

/** Rejects malformed rows; `startConvexSubscription` logs the throw and publishes nothing. */
function parseAgentConfigInboxSnapshot(raw: unknown): readonly AgentConfigInboxEvent[] {
  return mapAgentConfigInboxRows(raw);
}

/** Whole-feed snapshot identity. An identical consecutive inbox snapshot is not re-notified. */
function agentConfigInboxSnapshotKey(events: readonly AgentConfigInboxEvent[]): string {
  return JSON.stringify(events);
}

export function createAgentConfigInboxFeed(deps: InboundSourceDeps): AgentConfigInboxFeed {
  const channel = createNotificationChannel<AgentConfigInboxFeedNotification>('agent-config-inbox');
  const def: ConvexSubscriptionDef<readonly AgentConfigInboxEvent[]> = {
    name: 'agent-config-inbox',
    query: api.daemon.agentConfigInbox.listPending,
    // Convex session args are strings outside the server; brand once at the boundary.
    args: { sessionId: deps.sessionId as SessionId, machineId: deps.machineId },
    parse: parseAgentConfigInboxSnapshot,
    snapshotKey: agentConfigInboxSnapshotKey,
  };
  let subscription: InboundSourceHandle | undefined;

  return {
    subscribe(listener) {
      const unsubscribe = channel.subscribe(listener);
      if (!subscription) {
        subscription = startConvexSubscription({
          wsClient: deps.wsClient,
          def,
          onPayload: (events) => channel.publish({ kind: 'snapshot', events }),
        });
      }
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        unsubscribe();
        if (channel.listenerCount() === 0) {
          subscription?.stop();
          subscription = undefined;
        }
      };
    },
  };
}
