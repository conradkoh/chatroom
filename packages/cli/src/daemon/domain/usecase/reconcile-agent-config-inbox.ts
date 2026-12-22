/**
 * Agent-config inbox reconcile policy for the workspace configuration service.
 *
 * The service owns the durable applied state, the stream head, the ack timer,
 * and the sync chain. This module holds the pure decisions: config keys, event
 * acceptance, the applied prefix, slot state derivation, and the ack-retry
 * guard.
 */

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

/**
 * Fields every configuration event shapes local state with. The adapter
 * supplies the decoded row; the policy depends only on these fields.
 */
export interface AgentConfigEventFields {
  readonly _creationTime: number;
  readonly machineId: string;
  readonly chatroomId: string;
  readonly role: string;
  readonly agentType: string;
  readonly agentHarness: string;
  readonly model: string;
  readonly workingDir: string;
}

/** One configuration stream entry. `seq` places it in the per-machine stream order. */
export interface AgentConfigReconcileEvent extends AgentConfigEventFields {
  readonly eventId: string;
  readonly seq: number;
}

/** One applied slot configuration and the stream position that wrote it. */
export interface AppliedSlotConfig extends AgentConfigEntry {
  readonly seq: number;
}

/**
 * Durable applied configuration prefix, stored in `inboxes.sqlite`. Decisions
 * read this state only: `appliedSeq` is the last applied stream position.
 */
export interface AppliedAgentConfigState {
  readonly appliedSeq: number;
  readonly configs: Readonly<Record<string, AppliedSlotConfig>>;
  readonly latestSlotKeyByRole: Readonly<Record<string, string>>;
}

/** The prefix before any event: cursor at zero, no configuration. */
export const EMPTY_APPLIED_AGENT_CONFIG_STATE: AppliedAgentConfigState = {
  appliedSeq: 0,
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
 * The next stream position after the cursor, or undefined when the stream
 * holds a gap. A gap waits: the cursor never skips ahead of a missing position.
 */
export function nextApplicableSeq(
  state: AppliedAgentConfigState,
  events: readonly AgentConfigReconcileEvent[]
): number | undefined {
  const next = state.appliedSeq + 1;
  return events.some((event) => event.seq === next) ? next : undefined;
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
    appliedSeq: state.appliedSeq,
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
 * Applies one stream event and advances the cursor to its `seq`. The caller
 * applies only the event at `appliedSeq + 1`; a repeated or older event is
 * never passed here.
 */
export function applyConfigEvent(
  state: AppliedAgentConfigState,
  event: AgentConfigReconcileEvent,
  rejection: AgentConfigEventRejection | undefined
): AppliedAgentConfigState {
  return { ...upsertSlotConfig(state, event, rejection, event.seq), appliedSeq: event.seq };
}

/**
 * Seeds an event written before the stream existed. It takes no stream
 * position: the cursor stays where it is.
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
 * cursor reached the stream head; an unknown head cannot prove absence.
 */
export function configStateForSlot(
  state: AppliedAgentConfigState,
  headSeq: number | undefined,
  slotKey: string | undefined
): AgentConfigState {
  if (isSlotCovered(state, slotKey)) return 'ready';
  return cursorReachedHead(state.appliedSeq, headSeq) ? 'absent' : 'syncing';
}

/** True when an applied configuration covers the slot. */
function isSlotCovered(state: AppliedAgentConfigState, slotKey: string | undefined): boolean {
  return slotKey !== undefined && state.configs[slotKey] !== undefined;
}

/** True only at a known head: an unknown head cannot prove absence. */
function cursorReachedHead(appliedSeq: number, headSeq: number | undefined): boolean {
  return headSeq !== undefined && appliedSeq >= headSeq;
}

/** True when the service can schedule an acknowledgement retry timer. */
export function shouldScheduleAckRetry(state: {
  stopped: boolean;
  timerScheduled: boolean;
  stillPending: boolean;
}): boolean {
  return !state.stopped && !state.timerScheduled && state.stillPending;
}
