import type { SessionId } from 'convex-helpers/server/sessions';

import { api } from '../../../api.js';
import type { InboundSourceDeps, InboundSourceHandle, PendingRowHandler } from '../contract.js';

export function startFileTreeReleaseRequestSubscriber(
  deps: InboundSourceDeps,
  onDrain: PendingRowHandler
): InboundSourceHandle {
  let lastRevision: number | null = null;
  const sessionId = deps.sessionId as SessionId;

  const maybeWake = (revision: number): void => {
    if (lastRevision === revision) return;
    lastRevision = revision;
    void onDrain();
  };

  const unsub = deps.wsClient.onUpdate(
    api.workspaceFiles.subscribeMachineFileTreeReleaseHead,
    { sessionId, machineId: deps.machineId },
    (head) => {
      if (!head) {
        lastRevision = null;
        return;
      }
      maybeWake(head.revision);
    },
    (err: unknown) => {
      console.warn(
        `[inbound:file-tree-release-request] subscription error: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  );

  return {
    async stop() {
      unsub();
    },
  };
}
