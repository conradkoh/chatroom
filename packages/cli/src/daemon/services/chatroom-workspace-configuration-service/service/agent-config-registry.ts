import type { AgentConfigInboxEvent } from '../../../../infrastructure/mappers/map-agent-config-inbox-rows.js';
import {
  ackWorkerCount,
  advancesRolePointer,
  configEntryKey,
  configRoleKey,
  configSlotKey,
  planAgentConfigBatch,
  selectAgentConfigEventRejection,
  shouldScheduleAckRetry,
  supersedesSlotEvent,
  toAgentConfigEntry,
  type AgentConfigBatchEntry,
  type AgentConfigEntry,
} from '../../../domain/usecase/reconcile-agent-config-inbox.js';
import type { AgentConfigInboxFeed } from '../../../inbound/state-feed/agent-config-inbox-feed.js';
import { createConvexAgentConfigGateway } from '../infrastructure/adapters/convex-agent-config-gateway.js';

export type { AgentConfigEntry } from '../../../domain/usecase/reconcile-agent-config-inbox.js';

export interface AgentConfigRegistryDependencies {
  readonly sessionId: string;
  readonly machineId: string;
  readonly backend: {
    mutation: (fn: unknown, args: Record<string, unknown>) => Promise<unknown>;
    query: (fn: unknown, args: Record<string, unknown>) => Promise<unknown>;
  };
}

/** Delay between acknowledgement retries until the backend confirms. */
const ACK_RETRY_DELAY_MS = 1_000;

/** Prevent a pending acknowledgement timer from keeping the daemon alive. */
function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  timer.unref?.();
}

/** Slot and role a queued inbox event keeps `syncing` until acknowledgement. */
interface PendingEventTarget {
  readonly configKey: string;
  readonly roleKey: string;
}

export interface AgentConfigRegistry {
  /**
   * Replays pending inbox events, then follows the live inbox feed. With a
   * `feed` the feed's initial snapshot is the boot replay; without one, the
   * pending list is fetched once (test / offline mode).
   */
  start(feed?: AgentConfigInboxFeed): Promise<void>;
  /** Detaches the watch and cancels ack retries; applied entries stay readable. */
  stop(): void;
  /**
   * Agent config for one workspace slot `(chatroomId, role, workingDir)`.
   * Without a directory the newest config for the role is returned, preserving
   * legacy callers that only know the role.
   */
  get(chatroomId: string, role: string, workingDir?: string): AgentConfigEntry | undefined;
  /** Whether config is ready, still synchronizing, or absent for this machine. */
  state?(chatroomId: string, role: string, workingDir?: string): 'ready' | 'syncing' | 'absent';
}

/**
 * Daemon-local read model of "who runs where and how", fed exclusively by the
 * `chatroomWorkspaceAgentConfigInbox` durable inbox (served via
 * `api.daemon.agentConfigInbox`).
 *
 * Delivery reads this service at decision time; the agent process service
 * never does — it receives config in its start inputs at spawn time.
 *
 * Configurations are keyed by room, normalized role and directory. Role-only
 * reads use the newest entry for that role.
 *
 * Failure boundaries are deliberately split: an event is applied to the local
 * map *before* it is acknowledged, and acknowledgements retry until the
 * backend confirms. A lost ack therefore re-delivers the event on the next
 * boot without re-applying work — applying is idempotent upsert per
 * `(chatroomId, role, directory)`. A queued event marks its slot and role
 * `syncing` before its reconcile runs, so no reader sees `absent` for a config
 * that still waits in the inbox.
 */
export function createAgentConfigRegistry(
  deps: AgentConfigRegistryDependencies
): AgentConfigRegistry {
  const gateway = createConvexAgentConfigGateway(deps.backend);

  /** Applied agent configs, keyed `chatroomId:role:normalizedDir`. */
  const configs = new Map<string, AgentConfigEntry>();
  /** Creation time of the newest applied event per config key. */
  const latestEventTimes = new Map<string, number>();
  /** Events seen but not yet durably acked; guards ack retries. */
  const pendingEventIds = new Set<string>();
  /** Slot and role each queued event keeps `syncing` until it acknowledges. */
  const pendingEventTargets = new Map<string, PendingEventTarget>();
  /** Event ids the backend has confirmed processed; a repeat snapshot skips them. */
  const acknowledgedEventIds = new Set<string>();
  const ackRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let stopped = false;
  let initialReplayComplete = false;
  let stopWatch: (() => void) | undefined;

  /** Newest applied slot key per `(chatroomId, role)` for legacy role-only reads. */
  const latestSlotKeyByRole = new Map<string, string>();

  const slotKeyFor = (
    chatroomId: string,
    role: string,
    workingDir: string | undefined
  ): string | undefined => configSlotKey(latestSlotKeyByRole, chatroomId, role, workingDir);

  /** Whether a queued event keeps this slot key `syncing` until its acknowledgement. */
  const isSlotPending = (configKey: string): boolean =>
    [...pendingEventTargets.values()].some((target) => target.configKey === configKey);

  /** Whether a queued event keeps this role key `syncing` until its acknowledgement. */
  const isRolePending = (roleKey: string): boolean =>
    [...pendingEventTargets.values()].some((target) => target.roleKey === roleKey);

  /**
   * Validates and applies one event. Returns false for events that must not
   * shape local state (foreign machine, non-remote agent); those are logged
   * and still acked so they never replay.
   */
  // fallow-ignore-next-line complexity
  const applyEvent = (event: AgentConfigInboxEvent): boolean => {
    const key = configEntryKey(event.chatroomId, event.role, event.workingDir);
    const rejection = selectAgentConfigEventRejection(event, deps.machineId);
    if (rejection === 'foreign-machine') {
      console.warn(
        `[AgentConfigRegistry] ignoring config event for foreign machine ${event.machineId}`
      );
      return false;
    }
    if (rejection === 'non-remote') {
      console.warn(
        `[AgentConfigRegistry] ignoring non-remote config event (agentType=${event.agentType})`
      );
      return false;
    }
    if (!supersedesSlotEvent(latestEventTimes.get(key), event._creationTime)) return true;
    latestEventTimes.set(key, event._creationTime);
    // The role-only pointer follows the newest applied slot. Replaying an older
    // directory's event (for example an older pending row behind a newer
    // processed one) must not move it backwards.
    const role = configRoleKey(event.chatroomId, event.role);
    const currentSlot = latestSlotKeyByRole.get(role);
    const currentSlotTime =
      currentSlot === undefined ? undefined : latestEventTimes.get(currentSlot);
    if (advancesRolePointer(event._creationTime, currentSlotTime)) {
      latestSlotKeyByRole.set(role, key);
    }
    configs.set(key, toAgentConfigEntry(event));
    return true;
  };

  /**
   * Marks a queued batch pending before its reconcile runs. The retry guard
   * covers every queued event, including foreign-machine and non-remote
   * events; the `syncing` mark covers local remote events only. A repeat
   * snapshot skips an event the backend already confirmed.
   */
  const markBatchPending = (plan: readonly AgentConfigBatchEntry[]): void => {
    for (const entry of plan) {
      if (acknowledgedEventIds.has(entry.eventId)) continue;
      pendingEventIds.add(entry.eventId);
      if (selectAgentConfigEventRejection(entry.event, deps.machineId) !== undefined) continue;
      pendingEventTargets.set(entry.eventId, {
        configKey: entry.configKey,
        roleKey: entry.roleKey,
      });
    }
  };

  /** Clears pending marks once an event is durably acknowledged. */
  const releasePendingEvent = (eventId: string): void => {
    pendingEventIds.delete(eventId);
    pendingEventTargets.delete(eventId);
  };

  /** Ack one event, retrying with backoff until the backend confirms. */
  const acknowledge = async (eventId: string): Promise<void> => {
    try {
      await gateway.markAgentConfigEventProcessed({
        sessionId: deps.sessionId,
        machineId: deps.machineId,
        eventId,
      });
      acknowledgedEventIds.add(eventId);
      releasePendingEvent(eventId);
      const timer = ackRetryTimers.get(eventId);
      if (timer) clearTimeout(timer);
      ackRetryTimers.delete(eventId);
    } catch (error) {
      console.warn('[AgentConfigRegistry] config event acknowledgement failed:', error);
      scheduleAckRetry(eventId);
    }
  };

  const scheduleAckRetry = (eventId: string): void => {
    if (
      !shouldScheduleAckRetry({
        stopped,
        timerScheduled: ackRetryTimers.has(eventId),
        stillPending: pendingEventIds.has(eventId),
      })
    ) {
      return;
    }

    const timer = setTimeout(() => {
      ackRetryTimers.delete(eventId);
      void acknowledge(eventId);
    }, ACK_RETRY_DELAY_MS);
    unrefTimer(timer);
    ackRetryTimers.set(eventId, timer);
  };

  /**
   * Applies already-processed rows from the `listLatest` snapshot. The backend
   * only returns processed rows there, so acknowledging them again would pay a
   * round trip per row without changing backend state.
   */
  const applySnapshot = (events: readonly AgentConfigInboxEvent[]): void => {
    for (const event of events) {
      if (stopped) return;
      applyEvent(event);
    }
  };

  /** Acknowledges pending events with at most `ACK_CONCURRENCY` in flight. */
  const acknowledgePending = async (eventIds: readonly string[]): Promise<void> => {
    let next = 0;
    const worker = async (): Promise<void> => {
      while (!stopped) {
        const eventId = eventIds[next];
        next += 1;
        if (eventId === undefined) return;
        await acknowledge(eventId);
      }
    };
    const workers = ackWorkerCount(eventIds.length);
    await Promise.all(Array.from({ length: workers }, () => worker()));
  };

  /** Keep the skip set bounded: a processed row never returns to the pending inbox. */
  const pruneAcknowledged = (
    plan: readonly AgentConfigBatchEntry<AgentConfigInboxEvent>[]
  ): void => {
    const plannedIds = plan.map((entry) => entry.eventId);
    for (const eventId of [...acknowledgedEventIds]) {
      if (!plannedIds.includes(eventId)) acknowledgedEventIds.delete(eventId);
    }
  };

  /**
   * Applies a pending batch in `createdAt` order (the backend query is
   * ascending), so a superseding config event always wins over the one it
   * replaces. Every event is applied before acknowledgement starts; bounded
   * concurrency keeps a large pending batch from serialising on round trips.
   * An event the backend already confirmed is skipped, so a repeat snapshot
   * never pays for or repeats its acknowledgement.
   */
  const reconcilePlan = async (
    plan: readonly AgentConfigBatchEntry<AgentConfigInboxEvent>[]
  ): Promise<void> => {
    const unacknowledged = plan.filter((entry) => !acknowledgedEventIds.has(entry.eventId));
    for (const entry of unacknowledged) {
      if (stopped) return;
      applyEvent(entry.event);
    }
    await acknowledgePending(unacknowledged.map((entry) => entry.eventId));
    pruneAcknowledged(plan);
  };

  /** Marks a fetched batch pending, then applies and acknowledges it. */
  const reconcile = async (events: readonly AgentConfigInboxEvent[]): Promise<void> => {
    const plan = planAgentConfigBatch(events);
    markBatchPending(plan);
    await reconcilePlan(plan);
  };

  let reconcileChain = Promise.resolve();
  const enqueueEvents = (events: readonly AgentConfigInboxEvent[]): Promise<void> => {
    const plan = planAgentConfigBatch(events);
    // Mark the batch queued now, before the chain reaches it, so reads report
    // `syncing` while a new event waits behind an in-flight acknowledgement.
    markBatchPending(plan);
    reconcileChain = reconcileChain.then(() => reconcilePlan(plan));
    return reconcileChain;
  };

  const startWatch = (feed: AgentConfigInboxFeed): void => {
    if (stopWatch) return;

    // The feed's first snapshot holds the current pending rows, which doubles
    // as the boot-time replay; no separate fetch is needed.
    stopWatch = feed.subscribe((notification) => {
      void enqueueEvents(notification.events).finally(() => {
        initialReplayComplete = true;
      });
    });
  };

  const replayPending = async (): Promise<void> => {
    try {
      // Rehydrate the last applied config first; processed inbox rows are no
      // longer returned by listPending after acknowledgement.
      applySnapshot(
        await gateway.listLatestAgentConfigEvents({
          sessionId: deps.sessionId,
          machineId: deps.machineId,
        })
      );
      await reconcile(
        await gateway.listPendingAgentConfigEvents({
          sessionId: deps.sessionId,
          machineId: deps.machineId,
        })
      );
      initialReplayComplete = true;
    } catch (error) {
      console.error(
        '[AgentConfigRegistry] agent config inbox rows deviate from the declared structure — skipping batch:',
        error
      );
    }
  };

  return {
    start: async (feed) => {
      stopped = false;
      if (feed) {
        try {
          applySnapshot(
            await gateway.listLatestAgentConfigEvents({
              sessionId: deps.sessionId,
              machineId: deps.machineId,
            })
          );
        } catch (error) {
          console.warn('[AgentConfigRegistry] latest config bootstrap failed:', error);
        }
        startWatch(feed);
        return;
      }
      await replayPending();
    },
    stop: () => {
      stopped = true;
      stopWatch?.();
      stopWatch = undefined;
      pendingEventIds.clear();
      pendingEventTargets.clear();
      acknowledgedEventIds.clear();
      initialReplayComplete = false;
      for (const timer of ackRetryTimers.values()) clearTimeout(timer);
      ackRetryTimers.clear();
    },
    get: (chatroomId, role, workingDir) => {
      const key = slotKeyFor(chatroomId, role, workingDir);
      return key === undefined ? undefined : configs.get(key);
    },
    // fallow-ignore-next-line complexity
    state: (chatroomId, role, workingDir) => {
      if (!initialReplayComplete) return 'syncing';
      const key = slotKeyFor(chatroomId, role, workingDir);
      // A queued event with no applied slot yet is a wait, not absence.
      if (key === undefined) {
        return isRolePending(configRoleKey(chatroomId, role)) ? 'syncing' : 'absent';
      }
      if (isSlotPending(key)) return 'syncing';
      return configs.has(key) ? 'ready' : 'absent';
    },
  };
}
