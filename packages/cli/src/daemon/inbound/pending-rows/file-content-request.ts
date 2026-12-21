// fallow-ignore-file code-duplication
import type { SessionId } from 'convex-helpers/server/sessions';

import { api } from '../../../api.js';
import type { InboundSourceDeps, InboundSourceHandle, PendingRowHandler } from '../contract.js';
import {
  drainPendingRequestSnapshotDedup,
  pendingConvexId,
  type PendingRowWithId,
} from '../core/pending-row-dedup.js';

interface PendingFileRequest extends PendingRowWithId {
  workingDir?: string | undefined;
  filePath?: string | undefined;
  updatedAt?: number | undefined;
}

function contentRequestSnapshot(req: PendingFileRequest): string {
  return `${pendingConvexId(req)}:${req.workingDir ?? ''}:${req.filePath ?? ''}:${req.updatedAt ?? 0}`;
}

export function startFileContentRequestSubscriber(
  deps: InboundSourceDeps,
  onDrain: PendingRowHandler
): InboundSourceHandle {
  const last = new Map<string, string>();
  const sessionId = deps.sessionId as SessionId;

  const unsub = deps.wsClient.onUpdate(
    api.workspaceFiles.getPendingFileContentRequests,
    { sessionId, machineId: deps.machineId },
    // fallow-ignore-next-line complexity
    (requests: PendingFileRequest[] | null) => {
      const newRequestIds = drainPendingRequestSnapshotDedup(
        requests,
        last,
        contentRequestSnapshot
      );
      for (const _newRequestId of newRequestIds) void onDrain();
    },
    (err: unknown) => {
      console.warn(
        `[inbound:file-content-request] subscription error: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  );

  return {
    async stop() {
      unsub();
    },
  };
}
