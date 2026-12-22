import { z } from 'zod';

import type {
  AgentConfigInboxEvent,
  AgentConfigStreamEvent,
} from '../../../../infrastructure/mappers/map-agent-config-inbox-rows.js';
import {
  applyConfigEvent,
  configSlotKey,
  configStateForSlot,
  EMPTY_APPLIED_AGENT_CONFIG_STATE,
  nextApplicableSeq,
  seedLegacyConfig,
  selectAgentConfigEventRejection,
  shouldScheduleAckRetry,
  type AgentConfigEntry,
  type AgentConfigEventFields,
  type AgentConfigState,
  type AppliedAgentConfigState,
} from '../../../domain/usecase/reconcile-agent-config-inbox.js';
import type { AgentConfigInboxFeed } from '../../../inbound/state-feed/agent-config-inbox-feed.js';
import type { InboxStateStore } from '../../../infrastructure/inbox/index.js';
import { createConvexAgentConfigGateway } from '../infrastructure/adapters/convex-agent-config-gateway.js';

export type {
  AgentConfigEntry,
  AgentConfigState,
} from '../../../domain/usecase/reconcile-agent-config-inbox.js';

export interface AgentConfigRegistryDependencies {
  readonly sessionId: string;
  readonly machineId: string;
  readonly backend: {
    mutation: (fn: unknown, args: Record<string, unknown>) => Promise<unknown>;
    query: (fn: unknown, args: Record<string, unknown>) => Promise<unknown>;
  };
  /** Durable applied state, kept in `inboxes.sqlite` across daemon restarts. */
  readonly store: InboxStateStore;
}

/** Delay between acknowledgement retries until the backend confirms. */
const ACK_RETRY_DELAY_MS = 1_000;

/** Durable state key: one applied prefix per machine. */
const STATE_INBOX_TYPE = 'agent-config';

/**
 * Declared structure of the durable applied prefix in `inboxes.sqlite`. The
 * explicit `ZodType<AppliedAgentConfigState>` annotation makes the compiler
 * reject a schema whose output no longer matches the domain type, so the
 * runtime check and the static type cannot drift apart. Unknown fields are
 * stripped so a newer daemon's extra state field cannot make an older reader
 * drop the prefix.
 */
const appliedSlotConfigSchema = z.object({
  agentHarness: z.string(),
  model: z.string(),
  workingDir: z.string(),
  seq: z.number().int().nonnegative(),
});

const appliedAgentConfigStateSchema: z.ZodType<AppliedAgentConfigState> = z.object({
  appliedSeq: z.number().int().nonnegative(),
  configs: z.record(z.string(), appliedSlotConfigSchema),
  latestSlotKeyByRole: z.record(z.string(), z.string()),
});

/** Prevent a pending acknowledgement timer from keeping the daemon alive. */
function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  timer.unref?.();
}

/**
 * Restores the durable applied prefix. A missing record means this machine
 * never synced on this store; a malformed record is dropped so the sync
 * rebuilds the prefix from the stream and the legacy seed.
 */
function loadAppliedState(
  store: InboxStateStore,
  machineId: string
): AppliedAgentConfigState | null {
  const record = store.get({ inboxType: STATE_INBOX_TYPE, scopeKey: machineId });
  if (record === null) return null;
  const parsed = appliedAgentConfigStateSchema.safeParse(record.state);
  if (!parsed.success) {
    console.warn(
      `[AgentConfigRegistry] ignoring malformed durable config state: ${parsed.error.message}`
    );
    return null;
  }
  return parsed.data;
}

export interface AgentConfigRegistry {
  /**
   * Restores the durable applied prefix, syncs the stream up to the head, then
   * follows the inbox watch. Without a `feed`, the sync runs once (test /
   * offline mode).
   */
  start(feed?: AgentConfigInboxFeed): Promise<void>;
  /** Detaches the watch and cancels ack retries; applied entries stay readable. */
  stop(): void;
  /**
   * Agent config for one workspace slot `(chatroomId, role, workingDir)`.
   * Without a directory the newest applied slot for the role is returned,
   * preserving legacy callers that only know the role.
   */
  get(chatroomId: string, role: string, workingDir?: string): AgentConfigEntry | undefined;
  /** Whether the applied prefix is ready, syncing, or absent for this machine. */
  state(chatroomId: string, role: string, workingDir?: string): AgentConfigState;
}

/**
 * Daemon-local read model of "who runs where and how", fed exclusively by the
 * `chatroomWorkspaceAgentConfigInbox` stream (served via
 * `api.daemon.agentConfigInbox`).
 *
 * Delivery reads this service at decision time; the agent process service
 * never does — it receives config in its start inputs at spawn time.
 *
 * The applied prefix is durable: `appliedSeq`, the slot configurations, and
 * the newest slot per role live in `inboxes.sqlite`. Events are applied
 * strictly in `seq` order and stop at a gap; the cursor never skips ahead. The
 * prefix is persisted before the backend is told the cursor is processed.
 *
 * `state()` answers from the applied prefix and the stream head only: a queued
 * event after the cursor reads `syncing` (a wait), never `absent`. `absent`
 * means the cursor reached the head and no applied configuration covers the
 * slot.
 */
export function createAgentConfigRegistry(
  deps: AgentConfigRegistryDependencies
): AgentConfigRegistry {
  const gateway = createConvexAgentConfigGateway(deps.backend);
  const stateKey = { inboxType: STATE_INBOX_TYPE, scopeKey: deps.machineId };

  const restored = loadAppliedState(deps.store, deps.machineId);
  /** Durable applied prefix: the only state decisions read. */
  let appliedState: AppliedAgentConfigState = restored ?? EMPTY_APPLIED_AGENT_CONFIG_STATE;
  /** Stream head; undefined until a sync or snapshot proves it. */
  let headSeq: number | undefined;
  /** Highest prefix the backend confirmed processed (in-memory retry guard). */
  let acknowledgedCursor = appliedState.appliedSeq;
  /** No durable state existed, so pre-`seq` rows still need a seed. */
  let needsLegacySeed = restored === null;
  /** Pending acknowledgement retry timer. */
  let ackRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let stopWatch: (() => void) | undefined;

  /** Raises the known stream head; the head never moves backwards. */
  const observeHead = (seq: number | undefined): void => {
    if (seq === undefined) return;
    if (headSeq === undefined || seq > headSeq) headSeq = seq;
  };

  /** Highest `seq` in a pending snapshot: proof that the stream head is at least this. */
  const maxEventSeq = (events: readonly AgentConfigInboxEvent[]): number | undefined => {
    const seqs = events.flatMap((event) => (event.seq === undefined ? [] : [event.seq]));
    return seqs.length === 0 ? undefined : Math.max(...seqs);
  };

  /** Pre-`seq` rows only: the rows the legacy seed reads. */
  const legacyRows = (events: readonly AgentConfigInboxEvent[]): readonly AgentConfigInboxEvent[] =>
    events.filter((event) => event.seq === undefined);

  /** Logs and classifies one event that must not shape local state. */
  const rejectionOf = (
    event: Pick<AgentConfigEventFields, 'machineId' | 'agentType'>
  ): ReturnType<typeof selectAgentConfigEventRejection> => {
    const rejection = selectAgentConfigEventRejection(event, deps.machineId);
    if (rejection === 'foreign-machine') {
      console.warn(
        `[AgentConfigRegistry] ignoring config event for foreign machine ${event.machineId}`
      );
    }
    if (rejection === 'non-remote') {
      console.warn(
        `[AgentConfigRegistry] ignoring non-remote config event (agentType=${event.agentType})`
      );
    }
    return rejection;
  };

  /** Applies the contiguous stream entries after the cursor, in `seq` order. */
  const applyStreamEvents = (
    base: AppliedAgentConfigState,
    events: readonly AgentConfigStreamEvent[]
  ): AppliedAgentConfigState => {
    let next = base;
    for (;;) {
      const seq = nextApplicableSeq(next, events);
      const event = seq === undefined ? undefined : events.find((entry) => entry.seq === seq);
      if (event === undefined) return next;
      next = applyConfigEvent(next, event, rejectionOf(event));
    }
  };

  /** Best-effort ack for a pre-`seq` pending row; the prefix already holds it. */
  const acknowledgeLegacyEvent = async (eventId: string): Promise<void> => {
    try {
      await gateway.markAgentConfigEventProcessed({
        sessionId: deps.sessionId,
        machineId: deps.machineId,
        eventId,
      });
    } catch (error) {
      console.warn('[AgentConfigRegistry] legacy config event acknowledgement failed:', error);
    }
  };

  /**
   * Seeds rows written before the stream existed (no `seq`). They precede every
   * stream entry, so they fill the prefix at cursor zero in creation order.
   */
  const seedLegacyPrefix = async (): Promise<void> => {
    const [latest, pending] = await Promise.all([
      gateway.listLatestAgentConfigEvents({ sessionId: deps.sessionId, machineId: deps.machineId }),
      gateway.listPendingAgentConfigEvents({
        sessionId: deps.sessionId,
        machineId: deps.machineId,
      }),
    ]);
    const legacy = [...legacyRows(latest), ...legacyRows(pending)].sort(
      (a, b) => a._creationTime - b._creationTime
    );
    const seeded = legacy.reduce(
      (state, event) => seedLegacyConfig(state, event, rejectionOf(event)),
      appliedState
    );
    needsLegacySeed = false;
    if (seeded !== appliedState) {
      deps.store.save(stateKey, seeded);
      appliedState = seeded;
    }
    // Legacy pending rows are already in the prefix: ack them so the inbox clears.
    for (const event of legacyRows(pending)) {
      await acknowledgeLegacyEvent(event.eventId);
    }
  };

  const clearAckRetry = (): void => {
    if (ackRetryTimer !== undefined) clearTimeout(ackRetryTimer);
    ackRetryTimer = undefined;
  };

  /** Tells the backend which cursor is applied, retrying until it confirms. */
  const acknowledgeApplied = async (): Promise<void> => {
    const appliedSeq = appliedState.appliedSeq;
    try {
      await gateway.acknowledgeAgentConfigApplied({
        sessionId: deps.sessionId,
        machineId: deps.machineId,
        appliedSeq,
      });
      if (appliedSeq > acknowledgedCursor) acknowledgedCursor = appliedSeq;
      clearAckRetry();
    } catch (error) {
      console.warn('[AgentConfigRegistry] config acknowledgement failed:', error);
      scheduleAckRetry();
    }
  };

  const scheduleAckRetry = (): void => {
    if (
      !shouldScheduleAckRetry({
        stopped,
        timerScheduled: ackRetryTimer !== undefined,
        stillPending: appliedState.appliedSeq > acknowledgedCursor,
      })
    ) {
      return;
    }
    const timer = setTimeout(() => {
      ackRetryTimer = undefined;
      void acknowledgeApplied();
    }, ACK_RETRY_DELAY_MS);
    unrefTimer(timer);
    ackRetryTimer = timer;
  };

  /**
   * One sync: read the stream head and the entries after the cursor, apply the
   * contiguous prefix, persist it, then acknowledge the cursor. A gap stops the
   * prefix where it is and leaves `state()` reporting `syncing`.
   */
  const syncOnce = async (): Promise<void> => {
    if (needsLegacySeed) await seedLegacyPrefix();
    const head = await gateway.getAgentConfigHeadSeq({
      sessionId: deps.sessionId,
      machineId: deps.machineId,
    });
    observeHead(head);
    const events = await gateway.listAgentConfigEventsAfterSeq({
      sessionId: deps.sessionId,
      machineId: deps.machineId,
      afterSeq: appliedState.appliedSeq,
    });
    const next = applyStreamEvents(appliedState, events);
    if (stopped || next.appliedSeq === appliedState.appliedSeq) return;
    // Persist first: an acked row must always be in the applied prefix.
    deps.store.save(stateKey, next);
    appliedState = next;
    await acknowledgeApplied();
  };

  let syncChain = Promise.resolve();
  /** Queues one sync behind the in-flight one; a failure never breaks the chain. */
  const enqueueSync = (): Promise<void> => {
    syncChain = syncChain
      .then(() => (stopped ? undefined : syncOnce()))
      .catch((error) => {
        console.error('[AgentConfigRegistry] agent config sync failed:', error);
      });
    return syncChain;
  };

  const startWatch = (feed: AgentConfigInboxFeed): void => {
    if (stopWatch) return;
    stopWatch = feed.subscribe((notification) => {
      // A queued snapshot proves the head is past the cursor before the sync runs.
      observeHead(maxEventSeq(notification.events));
      void enqueueSync();
    });
  };

  return {
    start: async (feed) => {
      stopped = false;
      await enqueueSync();
      if (feed) startWatch(feed);
    },
    stop: () => {
      stopped = true;
      stopWatch?.();
      stopWatch = undefined;
      clearAckRetry();
    },
    get: (chatroomId, role, workingDir) => {
      const slotKey = configSlotKey(appliedState.latestSlotKeyByRole, chatroomId, role, workingDir);
      const config = slotKey === undefined ? undefined : appliedState.configs[slotKey];
      if (config === undefined) return undefined;
      return {
        agentHarness: config.agentHarness,
        model: config.model,
        workingDir: config.workingDir,
      };
    },
    state: (chatroomId, role, workingDir) => {
      const slotKey = configSlotKey(appliedState.latestSlotKeyByRole, chatroomId, role, workingDir);
      return configStateForSlot(appliedState, headSeq, slotKey);
    },
  };
}
