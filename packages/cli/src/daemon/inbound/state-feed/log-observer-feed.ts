// Each state feed spells out its own channel, snapshot gate, and watch: the inbound rules
// forbid hiding that wiring in shared code (see inbound/README.md).
// fallow-ignore-file code-duplication
import type { SessionId } from 'convex-helpers/server/sessions';
import { z } from 'zod';

import { api } from '../../../api.js';
import type { InboundSourceDeps, InboundSourceHandle, StateFeedHandler } from '../contract.js';
import {
  startConvexSubscription,
  type ConvexSubscriptionDef,
} from '../core/convex-subscription.js';
import { createNotificationChannel } from '../core/notification-channel.js';
import type { Unsubscribe } from '../core/types.js';

/** One command run with an active log observer. */
export type ObservedRun = {
  readonly runId: string;
  readonly pendingFullOutputSync: boolean;
};

/** One accepted snapshot of the command runs with active log observers. */
export type LogObserverFeedNotification = {
  readonly kind: 'snapshot';
  readonly runs: readonly ObservedRun[];
};

/**
 * Service-facing port of the log-observer feed. The first listener starts the Convex watch and
 * the last unsubscribe stops it. No listener backfill exists.
 */
export interface LogObserverFeed {
  subscribe(listener: StateFeedHandler<LogObserverFeedNotification>): Unsubscribe;
}

/** One row of `api.daemon.commands.listRunsWithLogObservers`. */
const observedRunRowSchema = z.object({
  _id: z.string(),
  pendingFullOutputSync: z.boolean().nullish(),
});

/** Rejects malformed rows; `startConvexSubscription` logs the throw and publishes nothing. */
function parseObservedRunsSnapshot(raw: unknown): readonly ObservedRun[] {
  return z
    .array(observedRunRowSchema)
    .parse(raw)
    .map((row) => ({
      runId: row._id,
      pendingFullOutputSync: row.pendingFullOutputSync === true,
    }));
}

/** Whole-feed snapshot identity. An identical consecutive run set is not re-notified. */
function observedRunsSnapshotKey(runs: readonly ObservedRun[]): string {
  return JSON.stringify(runs);
}

export function createLogObserverFeed(deps: InboundSourceDeps): LogObserverFeed {
  const channel = createNotificationChannel<LogObserverFeedNotification>('log-observer');
  const def: ConvexSubscriptionDef<readonly ObservedRun[]> = {
    name: 'log-observer',
    query: api.daemon.commands.listRunsWithLogObservers,
    // Convex session args are strings outside the server; brand once at the boundary.
    args: { sessionId: deps.sessionId as SessionId, machineId: deps.machineId },
    parse: parseObservedRunsSnapshot,
    snapshotKey: observedRunsSnapshotKey,
  };
  let subscription: InboundSourceHandle | undefined;

  return {
    subscribe(listener) {
      const unsubscribe = channel.subscribe(listener);
      if (!subscription) {
        subscription = startConvexSubscription({
          wsClient: deps.wsClient,
          def,
          onPayload: (runs) => channel.publish({ kind: 'snapshot', runs }),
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
