import type { SessionId } from 'convex-helpers/server/sessions';

import { api } from '../../../api.js';
import type { InboundSourceDeps, InboundSourceHandle, PendingRowHandler } from '../contract.js';
import { pendingConvexId, type PendingRowWithId } from '../core/pending-row-dedup.js';

interface PendingFileTreeRequest extends PendingRowWithId {
  workingDir?: string | undefined;
  force?: boolean | undefined;
  updatedAt?: number | undefined;
}

function pendingRequestsSnapshot(requests: PendingFileTreeRequest[]): string {
  return requests
    .filter((req) => req != null && typeof req === 'object')
    .map(
      (req) =>
        `${pendingConvexId(req)}:${req.workingDir ?? ''}:${req.force ? '1' : '0'}:${req.updatedAt ?? 0}`
    )
    .sort()
    .join('|');
}

export function startFileTreeRequestSubscriber(
  deps: InboundSourceDeps,
  onDrain: PendingRowHandler
): InboundSourceHandle {
  let lastSnapshot = '';
  const sessionId = deps.sessionId as SessionId;

  const unsub = deps.wsClient.onUpdate(
    api.workspaceFiles.getPendingFileTreeRequests,
    { sessionId, machineId: deps.machineId },
    // fallow-ignore-next-line complexity
    (requests: PendingFileTreeRequest[] | null) => {
      if (!requests?.length) {
        lastSnapshot = '';
        return;
      }

      const snapshot = pendingRequestsSnapshot(requests);
      if (!snapshot || snapshot === lastSnapshot) return;
      lastSnapshot = snapshot;

      if (!requests.some((req) => req != null && typeof req === 'object')) return;

      void onDrain();
    },
    (err: unknown) => {
      console.warn(
        `[inbound:file-tree-request] subscription error: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  );

  return {
    async stop() {
      unsub();
    },
  };
}
