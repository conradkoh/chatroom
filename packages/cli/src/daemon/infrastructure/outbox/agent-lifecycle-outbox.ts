import type { FunctionArgs } from 'convex/server';

import {
  agentLifecycleFactSchema,
  normalizeAgentLifecycleFact,
} from './agent-lifecycle-fact-schema.js';
import { openDurableFifoQueueStore } from '../repository/fifo-outbox/index.js';
import {
  createKeyedFifoBatchedOutboxRegistry,
  type KeyedFifoBatchedOutboxRegistry,
} from './lib/keyed-fifo-batched-outbox-registry.js';
import { isOutboxArgumentValidationError, type OutboxErrorLogger } from './lib/outbox-failure.js';
import { resolveOutboxDbPath } from './outbox-db-path.js';
import type { LifecycleOutboxOrder } from './outbox-order.js';
import type { api } from '../../../api.js';
import type {
  AgentLifecycleFact,
  DecodedAgentLifecycleFact,
} from '../../domain/entities/agent-lifecycle-fact.js';

/**
 * Compile-time compatibility check: the local domain fact union and the backend
 * wire fact union must keep the same `kind` set. A backend or domain rename
 * fails the build here.
 */
type BackendLifecycleFact = FunctionArgs<typeof api.machines.projectAgentLifecycleFact>['fact'];
type FactKind<T> = T extends { kind: infer Kind } ? Kind : never;
type LocalFactKind = FactKind<DecodedAgentLifecycleFact>;
type BackendFactKind = FactKind<BackendLifecycleFact>;
type AssertNoMember<T extends never> = T;
// fallow-ignore-next-line unused-export
export type LocalKindCompatibility = [
  AssertNoMember<Exclude<BackendFactKind, LocalFactKind>>,
  AssertNoMember<Exclude<LocalFactKind, BackendFactKind>>,
];

export const AGENT_LIFECYCLE_OUTBOX_BATCH_SIZE = 1;
/** Durable local acknowledgement, not confirmation of backend delivery. */
export type AgentLifecycleOutboxResult = { success: true };
export type AgentLifecycleDeliveryResult = {
  success: true;
  skipped?: boolean | undefined;
  rejectionReason?: string | undefined;
  clearedCount?: number | undefined;
};

/**
 * A queued lifecycle fact together with its materialized causal position.
 * Enqueue carries no order; the durable row id supplies it at dequeue.
 */
export type QueuedAgentLifecycleFact = {
  fact: DecodedAgentLifecycleFact;
  order?: LifecycleOutboxOrder | undefined;
};

/** One send call: the persisted fact plus its durable outbox position. */
export type AgentLifecycleSend = (
  fact: DecodedAgentLifecycleFact,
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
      const raw: unknown = JSON.parse(serialized);
      // A fresh enqueue is a producer write: it must already be a current fact.
      // A persisted row may be a legacy spawn, so it decodes at the read boundary
      // and carries the durable row id as its causal position.
      if (queueEntryId === undefined) return { fact: agentLifecycleFactSchema.parse(raw) };
      return {
        fact: normalizeAgentLifecycleFact(raw),
        order: { journalId: store.getOrCreateJournalId(), sequence: queueEntryId },
      };
    },
    retryDelayMs: 500,
    maxRetryDelayMs: 5 * 60_000,
    onError: options?.onError,
    logger: options?.logger,
    isPermanentError: isOutboxArgumentValidationError,
    classifyOutcome: (result, item) =>
      // A numbered marked stop enqueues its completion fact while the stream
      // handler still runs, so the fact can reach Convex before the cursor
      // acknowledgement. The barrier rejects it as `command_not_claimed` until
      // that acknowledgement lands. Keep the fact pending and retry it.
      result.skipped === true && result.rejectionReason === 'command_not_claimed'
        ? { kind: 'retry', item }
        : { kind: 'success' },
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

function agentLifecycleDeliveryKey(machineId: string, fact: AgentLifecycleFact): string {
  if (fact.kind === 'cleared_all_pids') return `${machineId}:__machine__`;
  if (fact.kind === 'chatroom_shutdown_complete')
    return `${machineId}:${fact.chatroomId}:shutdown:${fact.commandId}`;
  return `${machineId}:${fact.chatroomId}:${fact.role.toLowerCase()}`;
}

export function agentLifecycleKey(machineId: string, fact: AgentLifecycleFact): string {
  return agentLifecycleDeliveryKey(machineId, fact);
}
