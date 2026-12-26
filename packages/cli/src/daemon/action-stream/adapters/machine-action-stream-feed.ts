// Each state feed spells out its own channel, snapshot gate, and watch: the inbound rules
// forbid hiding that wiring in shared code (see inbound/README.md).
// fallow-ignore-file code-duplication
import type { SessionId } from 'convex-helpers/server/sessions';

import { api } from '../../../api.js';
import { mapMachineActionStreamHead } from '../../../infrastructure/mappers/map-machine-action-stream.js';
import type { MachineActionStreamHead } from '../../domain/entities/machine-action-stream.js';
import type { InboundSourceDeps, InboundSourceHandle } from '../../inbound/contract.js';
import {
  startConvexSubscription,
  type ConvexSubscriptionDef,
} from '../../inbound/core/convex-subscription.js';
import { createNotificationChannel } from '../../inbound/core/notification-channel.js';
import type { MachineActionStreamFeedPort } from '../domain/entities/ports.js';

/**
 * Convex-backed head watch for the machine action stream.
 * The first listener starts the watch and the last unsubscribe stops it. It
 * carries only the small head snapshot, never stream entries.
 */

/** Head identity: an identical consecutive head is not re-notified. */
function headSnapshotKey(head: MachineActionStreamHead): string {
  return `${head.streamId ?? 'none'}:${head.seq}:${head.acknowledgedSeq}`;
}

export function createMachineActionStreamFeed(
  deps: InboundSourceDeps
): MachineActionStreamFeedPort {
  const channel = createNotificationChannel<MachineActionStreamHead>('machine-action-stream');
  const def: ConvexSubscriptionDef<MachineActionStreamHead> = {
    name: 'machine-action-stream',
    query: api.daemon.machineActionStream.getHead,
    // Convex session args are strings outside the server; brand once at the boundary.
    args: { sessionId: deps.sessionId as SessionId, machineId: deps.machineId },
    parse: mapMachineActionStreamHead,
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
