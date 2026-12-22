import type { SessionId } from 'convex-helpers/server/sessions';

import { api } from '../../../api.js';
import type { InboundSourceDeps, InboundSourceHandle, PendingRowHandler } from '../contract.js';

interface PendingOpenSession {
  runId: string;
}

export function startAgenticQuerySessionSubscriber(
  deps: InboundSourceDeps,
  onDrain: PendingRowHandler
): InboundSourceHandle {
  const seen = new Set<string>();
  const sessionId = deps.sessionId as SessionId;

  const unsub = deps.wsClient.onUpdate(
    api.daemon.agenticQuery.runs.pendingForMachine,
    { sessionId, machineId: deps.machineId },
    // fallow-ignore-next-line complexity
    (pendingSessions: PendingOpenSession[] | null) => {
      if (!pendingSessions?.length) return;
      for (const session of pendingSessions) {
        if (session == null || typeof session !== 'object' || !('runId' in session)) continue;
        if (seen.has(session.runId)) continue;
        seen.add(session.runId);
        void onDrain();
      }
    },
    (err: unknown) => {
      console.warn(
        `[inbound:agentic-query-session] subscription error: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  );

  return {
    async stop() {
      unsub();
    },
  };
}
