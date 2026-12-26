import { z } from 'zod';

import {
  applyConfigEvent,
  configSlotKey,
  configStateForSlot,
  EMPTY_APPLIED_AGENT_CONFIG_STATE,
  selectAgentConfigEventRejection,
  type AgentConfigEntry,
  type AgentConfigEventFields,
  type AgentConfigState,
  type AgentConfigStreamEvent,
  type AppliedAgentConfigState,
  type MachineSyncPosition,
} from '../../../domain/usecase/reconcile-agent-config-inbox.js';
import type { InboxStateStore } from '../../../infrastructure/repository/inbox-state/index.js';

export type {
  AgentConfigEntry,
  AgentConfigState,
} from '../../../domain/usecase/reconcile-agent-config-inbox.js';

export interface AgentConfigRegistryDependencies {
  readonly machineId: string;
  /** Durable applied configuration map, kept in `inboxes.sqlite` across daemon restarts. */
  readonly store: InboxStateStore;
}

/** Durable state key: the applied configuration map for one machine. */
const STATE_INBOX_TYPE = 'agent-config';

/**
 * Declared structure of the durable applied configuration map in
 * `inboxes.sqlite`. The explicit `ZodType<AppliedAgentConfigState>` annotation
 * makes the compiler reject a schema whose output no longer matches the domain
 * type, so the runtime check and the static type cannot drift apart. Unknown
 * fields are stripped, so an older record carrying a retired cursor field
 * still loads its applied configurations.
 */
const appliedSlotConfigSchema = z.object({
  agentHarness: z.string(),
  model: z.string(),
  workingDir: z.string(),
  seq: z.number().int().nonnegative(),
});

const appliedAgentConfigStateSchema: z.ZodType<AppliedAgentConfigState> = z.object({
  configs: z.record(z.string(), appliedSlotConfigSchema),
  latestSlotKeyByRole: z.record(z.string(), z.string()),
});

/**
 * Restores the durable applied configuration map. A missing record means this
 * machine never synced on this store; a malformed record is dropped so the
 * prefix rebuilds from the stream.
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
   * Applies one configuration stream event and persists the applied
   * configuration map before the stream cursor advances.
   */
  applyStreamEvent(event: AgentConfigStreamEvent): void;
  /**
   * Clears the stream-fed applied configuration map for the rebound stream.
   * Runs synchronously before any await.
   */
  reset(): void;
  /**
   * Records the stream position `state()` derives from: the applied cursor and
   * the last observed head.
   */
  updateSyncPosition(position: MachineSyncPosition): void;
  /**
   * Agent config for one workspace slot `(chatroomId, role, workingDir)`.
   * Without a directory the newest applied slot for the role is returned,
   * preserving legacy callers that only know the role.
   */
  get(chatroomId: string, role: string, workingDir?: string): AgentConfigEntry | undefined;
  /** Whether the applied state is ready, syncing, or absent for this machine. */
  state(chatroomId: string, role: string, workingDir?: string): AgentConfigState;
}

/**
 * Daemon-local read model of "who runs where and how", fed exclusively by the
 * machine action stream's configuration entries.
 *
 * Delivery reads this service at decision time; the agent process service
 * never does — it receives config in its start inputs at spawn time.
 *
 * The applied configuration map is durable in `inboxes.sqlite`. The machine
 * action stream owns the cursor, the head, the acknowledgement, and the watch;
 * this service persists the map before the cursor advances and derives
 * `state()` from the position the stream reports.
 *
 * `state()` answers from the applied map and the stream position: a queued
 * event after the cursor reads `syncing` (a wait), never `absent`. `absent`
 * means the bound cursor reached the bound stream's head and no applied
 * configuration covers the slot. A reset clears the durable map so a stale
 * slot cannot read `ready` or `absent`.
 */
export function createAgentConfigRegistry(
  deps: AgentConfigRegistryDependencies
): AgentConfigRegistry {
  const stateKey = { inboxType: STATE_INBOX_TYPE, scopeKey: deps.machineId };

  const restored = loadAppliedState(deps.store, deps.machineId);
  /** Durable applied configuration map: the only configuration state decisions read. */
  let appliedState: AppliedAgentConfigState = restored ?? EMPTY_APPLIED_AGENT_CONFIG_STATE;
  /** Cursor and head last reported by the machine action stream. */
  let syncPosition: MachineSyncPosition = { appliedSeq: 0, headSeq: undefined };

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

  return {
    applyStreamEvent: (event) => {
      const next = applyConfigEvent(appliedState, event, rejectionOf(event));
      if (next === appliedState) return;
      deps.store.save(stateKey, next);
      appliedState = next;
    },
    reset: () => {
      appliedState = EMPTY_APPLIED_AGENT_CONFIG_STATE;
      syncPosition = { appliedSeq: 0, headSeq: undefined };
      deps.store.save(stateKey, appliedState);
    },
    updateSyncPosition: (position) => {
      syncPosition = position;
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
      return configStateForSlot(appliedState, syncPosition, slotKey);
    },
  };
}
