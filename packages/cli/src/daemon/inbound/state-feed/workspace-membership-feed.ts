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

/** One accepted snapshot of the machine's registered working directories. */
export type WorkspaceMembershipFeedNotification = {
  readonly kind: 'snapshot';
  readonly workingDirs: readonly string[];
};

/**
 * Service-facing port of the workspace-membership feed. The first listener starts the Convex
 * watch and the last unsubscribe stops it. A listener that subscribes after the first snapshot
 * receives that snapshot at once, so a later service still sees the current membership.
 */
export interface WorkspaceMembershipFeed {
  subscribe(listener: StateFeedHandler<WorkspaceMembershipFeedNotification>): Unsubscribe;
}

/** A snapshot is an array of strings. Empty is a valid membership, not an error. */
const workingDirsSchema = z.array(z.string());

/**
 * Rejects a payload that is not an array of strings, so the caller keeps the previous membership.
 * The whole snapshot is ignored, not the bad element, so one malformed entry cannot silently
 * remove a monitored directory.
 */
function parseWorkingDirs(payload: unknown): readonly string[] | null {
  const parsed = workingDirsSchema.safeParse(payload);
  if (!parsed.success) {
    console.warn(
      '[inbound:workspace-membership] ignoring snapshot that is not an array of strings'
    );
    return null;
  }
  return parsed.data;
}

/** Whole-feed snapshot identity. An identical consecutive membership snapshot is not re-notified. */
function workspaceMembershipSnapshotKey(workingDirs: readonly string[]): string {
  return JSON.stringify(workingDirs);
}

/** Delivers the remembered membership to a listener that joins after the first snapshot. */
function deliverLastSnapshot(
  listener: StateFeedHandler<WorkspaceMembershipFeedNotification>,
  workingDirs: readonly string[] | undefined
): void {
  if (workingDirs === undefined) return;
  try {
    listener({ kind: 'snapshot', workingDirs });
  } catch (error) {
    console.warn(
      `[inbound:workspace-membership] listener failed: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

export function createWorkspaceMembershipFeed(deps: InboundSourceDeps): WorkspaceMembershipFeed {
  const channel =
    createNotificationChannel<WorkspaceMembershipFeedNotification>('workspace-membership');
  const def: ConvexSubscriptionDef<readonly string[]> = {
    name: 'workspace-membership',
    query: api.workspaces.listRegisteredWorkingDirsForMachine,
    // Convex session args are strings outside the server; brand once at the boundary.
    args: { sessionId: deps.sessionId as SessionId, machineId: deps.machineId },
    parse: parseWorkingDirs,
    snapshotKey: workspaceMembershipSnapshotKey,
  };
  let subscription: InboundSourceHandle | undefined;
  let lastWorkingDirs: readonly string[] | undefined;

  /** Stops the watch when the last listener leaves and forgets the remembered snapshot. */
  const stopWatchWhenUnused = (): void => {
    if (channel.listenerCount() > 0) return;
    subscription?.stop();
    subscription = undefined;
    lastWorkingDirs = undefined;
  };

  return {
    subscribe(listener) {
      const unsubscribe = channel.subscribe(listener);
      // The watch is already running: hand over the current membership at once.
      deliverLastSnapshot(listener, lastWorkingDirs);
      if (!subscription) {
        subscription = startConvexSubscription({
          wsClient: deps.wsClient,
          def,
          onPayload: (workingDirs) => {
            lastWorkingDirs = workingDirs;
            channel.publish({ kind: 'snapshot', workingDirs });
          },
        });
      }
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        unsubscribe();
        stopWatchWhenUnused();
      };
    },
  };
}
