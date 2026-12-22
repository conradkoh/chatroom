import type { ConvexClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { api } from '../../../../api.js';
import type { AgentConfigInboxEvent } from '../infrastructure/adapters/convex-agent-config-gateway.js';
import {
  createConvexAgentConfigGateway,
  mapAgentConfigInboxRows,
} from '../infrastructure/adapters/convex-agent-config-gateway.js';

/** Runtime config for one `(chatroomId, role)` agent, resolved by the daemon. */
export interface AgentConfigEntry {
  readonly agentHarness: string;
  readonly model: string;
  readonly workingDir: string;
}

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

/** Maximum pending events acknowledged in parallel. */
const ACK_CONCURRENCY = 8;

/** Prevent a pending acknowledgement timer from keeping the daemon alive. */
function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  timer.unref?.();
}

/** Directory identity ignores surrounding whitespace and trailing slashes. */
function normalizeDir(value: string): string {
  return value.trim().replace(/[/\\]+$/, '');
}

/** Slot and role a queued inbox event keeps pending until acknowledgement. */
interface PendingEventTarget {
  readonly configKey: string;
  readonly roleKey: string;
}

export interface AgentConfigRegistry {
  /**
   * Replays pending inbox events, then follows the live inbox watch. With a
   * `wsClient` the watch's initial fire is the boot replay; without one, the
   * pending list is fetched once (test / offline mode).
   */
  start(wsClient?: ConvexClient): Promise<void>;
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
 * `(chatroomId, role, directory)`.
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
  const pendingConfigKeys = new Set<string>();
  const pendingRoleKeys = new Set<string>();
  const pendingEventTargets = new Map<string, PendingEventTarget>();
  /** Event ids the backend has confirmed processed; a repeat snapshot skips them. */
  const acknowledgedEventIds = new Set<string>();
  const ackRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let stopped = false;
  let initialReplayComplete = false;
  let stopWatch: (() => void) | undefined;

  /** Roles are case-insensitive across the daemon; keys normalize to lowercase. */
  const roleKey = (chatroomId: string, role: string): string =>
    `${chatroomId}:${role.toLowerCase()}`;

  /**
   * Identity is the workspace slot, not the role: one machine can run the same
   * role in two directories with different configs, and neither may overwrite
   * the other's cached entry.
   */
  const entryKey = (chatroomId: string, role: string, workingDir: string): string =>
    `${roleKey(chatroomId, role)}:${normalizeDir(workingDir)}`;

  /** Newest applied slot key per `(chatroomId, role)` for legacy role-only reads. */
  const latestSlotKeyByRole = new Map<string, string>();

  const slotKeyFor = (
    chatroomId: string,
    role: string,
    workingDir: string | undefined
  ): string | undefined =>
    workingDir === undefined
      ? latestSlotKeyByRole.get(roleKey(chatroomId, role))
      : entryKey(chatroomId, role, workingDir);

  /**
   * Validates and applies one event. Returns false for events that must not
   * shape local state (foreign machine, non-remote agent); those are logged
   * and still acked so they never replay.
   */
  // fallow-ignore-next-line complexity
  const applyEvent = (event: AgentConfigInboxEvent): boolean => {
    const key = entryKey(event.chatroomId, event.role, event.workingDir);
    if (event.machineId !== deps.machineId) {
      console.warn(
        `[AgentConfigRegistry] ignoring config event for foreign machine ${event.machineId}`
      );
      return false;
    }
    if (event.agentType !== 'remote') {
      console.warn(
        `[AgentConfigRegistry] ignoring non-remote config event (agentType=${event.agentType})`
      );
      return false;
    }
    if ((latestEventTimes.get(key) ?? -Infinity) >= event._creationTime) return true;
    latestEventTimes.set(key, event._creationTime);
    // The role-only pointer follows the newest applied slot. Replaying an older
    // directory's event (for example an older pending row behind a newer
    // processed one) must not move it backwards.
    const role = roleKey(event.chatroomId, event.role);
    const currentSlot = latestSlotKeyByRole.get(role);
    const currentSlotTime =
      currentSlot === undefined ? -Infinity : (latestEventTimes.get(currentSlot) ?? -Infinity);
    if (event._creationTime > currentSlotTime) latestSlotKeyByRole.set(role, key);
    configs.set(key, {
      agentHarness: event.agentHarness,
      model: event.model,
      workingDir: event.workingDir,
    });
    return true;
  };

  /**
   * Marks a slot and its role syncing until the event acknowledges. The watch
   * calls this before the serial reconcile chain runs, so a queued event is
   * never reported as absent while it waits. Every queued event keeps an
   * acknowledgement retry guard, including foreign or non-remote events.
   */
  const markEventQueued = (event: AgentConfigInboxEvent): void => {
    pendingEventIds.add(event.eventId);
    if (event.machineId !== deps.machineId || event.agentType !== 'remote') return;
    const configKey = entryKey(event.chatroomId, event.role, event.workingDir);
    const role = roleKey(event.chatroomId, event.role);
    pendingEventTargets.set(event.eventId, { configKey, roleKey: role });
    pendingConfigKeys.add(configKey);
    pendingRoleKeys.add(role);
  };

  /** Clears pending marks; a config key stays syncing until all its events ack. */
  const releasePendingEvent = (eventId: string): void => {
    pendingEventIds.delete(eventId);
    const target = pendingEventTargets.get(eventId);
    if (target === undefined) return;
    pendingEventTargets.delete(eventId);
    const remaining = [...pendingEventTargets.values()];
    if (!remaining.some((entry) => entry.configKey === target.configKey)) {
      pendingConfigKeys.delete(target.configKey);
    }
    if (!remaining.some((entry) => entry.roleKey === target.roleKey)) {
      pendingRoleKeys.delete(target.roleKey);
    }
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
    if (stopped) return;
    if (ackRetryTimers.has(eventId)) return;
    if (!pendingEventIds.has(eventId)) return;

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
    const workers = Math.min(ACK_CONCURRENCY, eventIds.length);
    await Promise.all(Array.from({ length: workers }, () => worker()));
  };

  /**
   * Applies a pending batch in `createdAt` order (the backend query is
   * ascending), so a superseding config event always wins over the one it
   * replaces. Every event is applied before acknowledgement starts; bounded
   * concurrency keeps a large pending batch from serialising on round trips.
   */
  const reconcile = async (events: readonly AgentConfigInboxEvent[]): Promise<void> => {
    const pendingIds: string[] = [];
    for (const event of events) {
      if (stopped) return;
      if (acknowledgedEventIds.has(event.eventId)) continue;
      markEventQueued(event);
      applyEvent(event);
      pendingIds.push(event.eventId);
    }
    await acknowledgePending(pendingIds);
    // Keep the skip set bounded: a processed row never returns to the pending inbox.
    const snapshotIds = new Set(events.map((event) => event.eventId));
    for (const eventId of acknowledgedEventIds) {
      if (!snapshotIds.has(eventId)) acknowledgedEventIds.delete(eventId);
    }
  };

  /**
   * Validates raw backend rows. A batch that fails validation is logged loudly
   * and left unprocessed — its events stay pending in the backend inbox and
   * are re-delivered on the next boot, rather than being acked or partially
   * applied.
   */
  const parseRows = (rows: unknown): readonly AgentConfigInboxEvent[] | undefined => {
    try {
      return mapAgentConfigInboxRows(rows);
    } catch (error) {
      console.error(
        '[AgentConfigRegistry] agent config inbox rows deviate from the declared structure — skipping batch:',
        error
      );
      return undefined;
    }
  };

  /** Newest pending snapshot not yet reconciled; a newer watch fire replaces it. */
  let queuedEvents: readonly AgentConfigInboxEvent[] | undefined;
  let drainPromise: Promise<void> | undefined;

  const drainQueue = async (): Promise<void> => {
    try {
      while (queuedEvents !== undefined) {
        const events = queuedEvents;
        queuedEvents = undefined;
        await reconcile(events);
      }
    } finally {
      drainPromise = undefined;
    }
  };

  const enqueueRows = (rows: unknown): Promise<void> => {
    const events = parseRows(rows);
    if (events === undefined) return drainPromise ?? Promise.resolve();
    // Mark the batch queued now, before reconciliation runs, so reads report
    // `syncing` while the rows wait. Already acknowledged rows are skipped so a
    // stale snapshot cannot keep a slot pending forever.
    for (const event of events) {
      if (!acknowledgedEventIds.has(event.eventId)) markEventQueued(event);
    }
    queuedEvents = events;
    if (drainPromise === undefined) drainPromise = drainQueue();
    return drainPromise;
  };

  const startWatch = (wsClient: ConvexClient): void => {
    if (stopWatch) return;

    // The watch fires immediately with the current pending rows, which doubles
    // as the boot-time replay; no separate fetch is needed.
    stopWatch = wsClient.onUpdate(
      api.daemon.agentConfigInbox.listPending,
      { sessionId: deps.sessionId as SessionId, machineId: deps.machineId },
      (rows) => {
        void enqueueRows(rows).finally(() => {
          initialReplayComplete = true;
        });
      },
      (error) => console.warn(`[daemon] agent-config watch error: ${String(error)}`)
    );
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
    start: async (wsClient) => {
      stopped = false;
      if (wsClient) {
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
        startWatch(wsClient);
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
      pendingConfigKeys.clear();
      pendingRoleKeys.clear();
      acknowledgedEventIds.clear();
      queuedEvents = undefined;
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
      // An empty key is never a real queue/config entry; it only means the
      // slot is unknown once boot replay has completed.
      const key = slotKeyFor(chatroomId, role, workingDir) ?? '';
      if (!initialReplayComplete || pendingConfigKeys.has(key)) return 'syncing';
      // A role with a queued event and no applied slot yet is syncing, not absent.
      if (key === '' && pendingRoleKeys.has(roleKey(chatroomId, role))) return 'syncing';
      return configs.has(key) ? 'ready' : 'absent';
    },
  };
}
