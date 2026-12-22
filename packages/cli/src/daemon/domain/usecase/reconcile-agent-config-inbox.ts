/**
 * Agent-config reconciliation policy for the workspace configuration service.
 *
 * This module holds the pure decisions: config keys, event acceptance, the
 * applied configuration map, and slot state derivation. The machine action
 * stream owns the durable cursor, the stream head, and the acknowledgement;
 * the service persists this state and answers read questions from it.
 */

import type {
  AgentConfigEventFields,
  AgentConfigStreamEvent,
  MachineSyncPosition,
} from '../entities/machine-action-stream.js';

export type {
  AgentConfigEventFields,
  AgentConfigStreamEvent,
  MachineSyncPosition,
} from '../entities/machine-action-stream.js';

/** Runtime config for one `(chatroomId, role)` agent, resolved by the daemon. */
export interface AgentConfigEntry {
  readonly agentHarness: string;
  readonly model: string;
  readonly workingDir: string;
}

/**
 * Synced-view answer for one slot. `ready` means the applied prefix covers the
 * slot; `syncing` means the cursor is behind the stream head; `absent` means
 * the cursor reached the head and no applied configuration covers the slot.
 */
export type AgentConfigState = 'ready' | 'syncing' | 'absent';

/** One configuration stream entry. `seq` places it in the per-machine stream order. */
export type AgentConfigReconcileEvent = AgentConfigStreamEvent;

/** One applied slot configuration and the stream position that wrote it. */
export interface AppliedSlotConfig extends AgentConfigEntry {
  readonly seq: number;
}

/**
 * Durable applied configuration map, stored in `inboxes.sqlite`. Decisions
 * read this state only; the machine action stream owns the cursor.
 */
export interface AppliedAgentConfigState {
  readonly configs: Readonly<Record<string, AppliedSlotConfig>>;
  readonly latestSlotKeyByRole: Readonly<Record<string, string>>;
}

/** The prefix before any event: no configuration. */
export const EMPTY_APPLIED_AGENT_CONFIG_STATE: AppliedAgentConfigState = {
  configs: {},
  latestSlotKeyByRole: {},
};

/** Directory identity ignores surrounding whitespace and trailing slashes. */
function normalizeConfigDir(value: string): string {
  return value.trim().replace(/[/\\]+$/, '');
}

/** Roles are case-insensitive across the daemon; keys normalize to lowercase. */
function configRoleKey(chatroomId: string, role: string): string {
  return `${chatroomId}:${role.toLowerCase()}`;
}

/**
 * Identity is the workspace slot, not the role: one machine can run the same
 * role in two directories with different configs, and neither may overwrite
 * the other's cached entry.
 */
function configEntryKey(chatroomId: string, role: string, workingDir: string): string {
  return `${configRoleKey(chatroomId, role)}:${normalizeConfigDir(workingDir)}`;
}

/** Slot key for a read: an explicit directory, or the newest slot of the role. */
export function configSlotKey(
  latestSlotKeyByRole: Readonly<Record<string, string>>,
  chatroomId: string,
  role: string,
  workingDir: string | undefined
): string | undefined {
  return workingDir === undefined
    ? latestSlotKeyByRole[configRoleKey(chatroomId, role)]
    : configEntryKey(chatroomId, role, workingDir);
}

/** Why an event must not shape local state; the service logs it and still applies its seq. */
export type AgentConfigEventRejection = 'foreign-machine' | 'non-remote';

/**
 * Rejection reason for one event, or undefined when the event may shape local
 * state. A foreign machine wins over a non-remote agent type.
 */
export function selectAgentConfigEventRejection(
  event: Pick<AgentConfigEventFields, 'machineId' | 'agentType'>,
  machineId: string
): AgentConfigEventRejection | undefined {
  if (event.machineId !== machineId) return 'foreign-machine';
  if (event.agentType !== 'remote') return 'non-remote';
  return undefined;
}

/** Config entry value one event writes into the applied state. */
function toAgentConfigEntry(event: AgentConfigEventFields): AgentConfigEntry {
  return { agentHarness: event.agentHarness, model: event.model, workingDir: event.workingDir };
}

/**
 * Upserts one accepted event's slot configuration and moves the role-only
 * pointer to its slot. A rejected event shapes no configuration.
 */
function upsertSlotConfig(
  state: AppliedAgentConfigState,
  event: AgentConfigEventFields,
  rejection: AgentConfigEventRejection | undefined,
  seq: number
): AppliedAgentConfigState {
  if (rejection !== undefined) return state;
  const key = configEntryKey(event.chatroomId, event.role, event.workingDir);
  return {
    configs: {
      ...state.configs,
      [key]: { ...toAgentConfigEntry(event), seq },
    },
    latestSlotKeyByRole: {
      ...state.latestSlotKeyByRole,
      [configRoleKey(event.chatroomId, event.role)]: key,
    },
  };
}

/**
 * Applies one stream event. The stream consumer applies only the event at
 * `appliedSeq + 1`; a repeated or older event is never passed here.
 */
export function applyConfigEvent(
  state: AppliedAgentConfigState,
  event: AgentConfigReconcileEvent,
  rejection: AgentConfigEventRejection | undefined
): AppliedAgentConfigState {
  return upsertSlotConfig(state, event, rejection, event.seq);
}

/**
 * Seeds an event written before the stream existed. It takes no stream
 * position: the slot records position zero.
 */
export function seedLegacyConfig(
  state: AppliedAgentConfigState,
  event: AgentConfigEventFields,
  rejection: AgentConfigEventRejection | undefined
): AppliedAgentConfigState {
  return upsertSlotConfig(state, event, rejection, 0);
}

/**
 * Derives the synced-view state of one slot. Absence is known only when the
 * bound cursor reached the bound stream's head; an unknown head cannot prove
 * absence.
 */
export function configStateForSlot(
  state: AppliedAgentConfigState,
  position: MachineSyncPosition,
  slotKey: string | undefined
): AgentConfigState {
  if (isSlotCovered(state, slotKey)) return 'ready';
  return cursorReachedHead(position.appliedSeq, position.headSeq) ? 'absent' : 'syncing';
}

/** True when an applied configuration covers the slot. */
function isSlotCovered(state: AppliedAgentConfigState, slotKey: string | undefined): boolean {
  return slotKey !== undefined && state.configs[slotKey] !== undefined;
}

/** True only at a known head: an unknown head cannot prove absence. */
function cursorReachedHead(appliedSeq: number, headSeq: number | undefined): boolean {
  return headSeq !== undefined && appliedSeq >= headSeq;
}
