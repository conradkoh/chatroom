// Each state feed spells out its own channel, snapshot gate, and watch: the inbound rules
// forbid hiding that wiring in shared code (see inbound/README.md).
// fallow-ignore-file code-duplication
import type { SessionId } from 'convex-helpers/server/sessions';
import { z } from 'zod';

import { api } from '../../../api.js';
import type { MachineActionStreamHead } from '../../domain/entities/machine-action-stream.js';
import type { InboundSourceDeps, InboundSourceHandle } from '../contract.js';
import {
  startConvexSubscription,
  type ConvexSubscriptionDef,
} from '../core/convex-subscription.js';
import { createNotificationChannel } from '../core/notification-channel.js';
import type { Unsubscribe } from '../core/types.js';

/**
 * Service-facing port of the machine action stream head watch. The first
 * listener starts the Convex watch and the last unsubscribe stops it. The
 * watch carries only the small head, never a snapshot payload.
 */
export interface MachineActionStreamFeed {
  subscribe(listener: (head: MachineActionStreamHead) => void): Unsubscribe;
}

const headSchema: z.ZodType<MachineActionStreamHead> = z.strictObject({
  seq: z.number().int().nonnegative(),
  acknowledgedSeq: z.number().int().nonnegative(),
});

/** Head identity: an identical consecutive head is not re-notified. */
function headSnapshotKey(head: MachineActionStreamHead): string {
  return `${head.seq}:${head.acknowledgedSeq}`;
}

export function createMachineActionStreamFeed(deps: InboundSourceDeps): MachineActionStreamFeed {
  const channel = createNotificationChannel<MachineActionStreamHead>('machine-action-stream');
  const def: ConvexSubscriptionDef<MachineActionStreamHead> = {
    name: 'machine-action-stream',
    query: api.daemon.machineActionStream.getHead,
    // Convex session args are strings outside the server; brand once at the boundary.
    args: { sessionId: deps.sessionId as SessionId, machineId: deps.machineId },
    parse: (raw) => headSchema.parse(raw),
    snapshotKey: headSnapshotKey,
  };
  let subscription: InboundSourceHandle | undefined;

  return {
    subscribe(listener) {
      const unsubscribe = channel.subscribe(listener);
      if (!subscription) {
        subscription = startConvexSubscription({
          wsClient: deps.wsClient,
          def,
          onPayload: (head) => channel.publish(head),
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
