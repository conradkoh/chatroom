import { openDurableFifoQueueStore } from './lib/durable-fifo-queue-store.js';
import {
  createKeyedFifoBatchedOutboxRegistry,
  type KeyedFifoBatchedOutboxRegistry,
} from './lib/keyed-fifo-batched-outbox-registry.js';
import { isOutboxArgumentValidationError, type OutboxErrorLogger } from './lib/outbox-failure.js';
import { resolveOutboxDbPath } from './outbox-db-path.js';
import type { LifecycleOutboxOrder } from './outbox-order.js';
import {
  agentLifecycleDeliveryKey,
  normalizeAgentLifecycleFact,
} from '../../domain/entities/agent-lifecycle-fact.js';
import type { AgentLifecycleFact } from '../../domain/entities/agent-lifecycle-fact.js';

export const AGENT_LIFECYCLE_OUTBOX_BATCH_SIZE = 1;
/** Durable local acknowledgement, not confirmation of backend delivery. */
export type AgentLifecycleOutboxResult = { success: true };
export type AgentLifecycleDeliveryResult = {
  success: true;
  skipped?: boolean | undefined;
  clearedCount?: number | undefined;
};

/**
 * A queued lifecycle fact together with its materialized causal position.
 * Enqueue carries no order; the durable row id supplies it at dequeue.
 */
export type QueuedAgentLifecycleFact = {
  fact: AgentLifecycleFact;
  order?: LifecycleOutboxOrder | undefined;
};

/** One send call: the persisted fact plus its durable outbox position. */
export type AgentLifecycleSend = (
  fact: AgentLifecycleFact,
  order?: LifecycleOutboxOrder | undefined
) => Promise<AgentLifecycleDeliveryResult>;

type LifecycleRegistry = KeyedFifoBatchedOutboxRegistry<
  QueuedAgentLifecycleFact,
  AgentLifecycleDeliveryResult
>;

export type AgentLifecycleOutboxRegistry = Omit<LifecycleRegistry, 'enqueue' | 'enqueueAndWait'> & {
  enqueue(key: string, fact: AgentLifecycleFact): Promise<AgentLifecycleOutboxResult>;
  enqueueAndWait(key: string, fact: AgentLifecycleFact): Promise<AgentLifecycleDeliveryResult>;
};

export function createAgentLifecycleOutboxRegistry(
  machineId: string,
  createSend: (key: string) => AgentLifecycleSend,
  options?: {
    onError?: ((key: string, error: unknown) => void) | undefined;
    logger?: OutboxErrorLogger | undefined;
  }
): AgentLifecycleOutboxRegistry {
  const store = openDurableFifoQueueStore(resolveOutboxDbPath(machineId, 'agent-lifecycle'));
  const registry = createKeyedFifoBatchedOutboxRegistry({
    store,
    batchSize: AGENT_LIFECYCLE_OUTBOX_BATCH_SIZE,
    createSend: (key) => async (items: QueuedAgentLifecycleFact[]) => {
      const results: AgentLifecycleDeliveryResult[] = [];
      for (const item of items) results.push(await createSend(key)(item.fact, item.order));
      return results;
    },
    serialize: (item) => JSON.stringify(item.fact),
    deserialize: (serialized, queueEntryId) => {
      const fact = normalizeAgentLifecycleFact(JSON.parse(serialized));
      // Attach the durable position only at dequeue. Enqueue validation has no
      // row id, and a persisted payload is never rewritten to carry one.
      return queueEntryId === undefined
        ? { fact }
        : { fact, order: { journalId: store.getOrCreateJournalId(), sequence: queueEntryId } };
    },
    retryDelayMs: 500,
    maxRetryDelayMs: 5 * 60_000,
    onError: options?.onError,
    logger: options?.logger,
    isPermanentError: isOutboxArgumentValidationError,
    classifyOutcome: () => ({ kind: 'success' }),
  });
  return {
    ...registry,
    enqueue: async (key, fact) => {
      await registry.enqueue(key, { fact });
      return { success: true };
    },
    enqueueAndWait: async (key, fact) => registry.enqueueAndWait(key, { fact }),
  };
}

export function agentLifecycleKey(machineId: string, fact: AgentLifecycleFact): string {
  return agentLifecycleDeliveryKey(machineId, fact);
}
