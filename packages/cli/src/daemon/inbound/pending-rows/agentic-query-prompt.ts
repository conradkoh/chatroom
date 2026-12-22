import type { SessionId } from 'convex-helpers/server/sessions';

import { api } from '../../../api.js';
import type { InboundSourceDeps, InboundSourceHandle, PendingRowHandler } from '../contract.js';

interface PendingMessage {
  runId: string;
}

interface PendingBatch {
  messages?: PendingMessage[] | undefined;
}

export function startAgenticQueryPromptSubscriber(
  deps: InboundSourceDeps,
  onDrain: PendingRowHandler
): InboundSourceHandle {
  let processing = false;
  const emittedThisDrain = new Set<string>();
  const sessionId = deps.sessionId as SessionId;

  // fallow-ignore-next-line complexity
  const drain = (batch: PendingBatch): void => {
    if (!batch.messages?.length) return;
    const runIds = new Set<string>();
    for (const message of batch.messages) {
      if (message == null || typeof message !== 'object' || !('runId' in message)) continue;
      runIds.add(message.runId);
    }
    for (const runId of runIds) {
      if (emittedThisDrain.has(runId)) continue;
      emittedThisDrain.add(runId);
      void onDrain();
    }
  };

  const unsub = deps.wsClient.onUpdate(
    api.daemon.agenticQuery.messages.pendingForMachine,
    { sessionId, machineId: deps.machineId },
    (batch: PendingBatch | null) => {
      if (!batch) return;
      if (processing) return;
      processing = true;
      try {
        drain(batch);
      } finally {
        processing = false;
        emittedThisDrain.clear();
      }
    },
    (err: unknown) => {
      console.warn(
        `[inbound:agentic-query-prompt] subscription error: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  );

  return {
    async stop() {
      unsub();
    },
  };
}
