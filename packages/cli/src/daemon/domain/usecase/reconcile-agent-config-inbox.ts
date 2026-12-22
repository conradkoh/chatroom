/**
 * Agent-config inbox reconcile policy for the workspace configuration service.
 *
 * The service keeps the config map, the pending ack set, ack timers, and the
 * reconcile chain. This module holds the pure decisions: config keys, event
 * acceptance, slot supersession, the role-only pointer, the pending batch, the
 * ack worker count, and the ack-retry guards.
 */

/** Runtime config for one `(chatroomId, role)` agent, resolved by the daemon. */
export interface AgentConfigEntry {
  readonly agentHarness: string;
  readonly model: string;
  readonly workingDir: string;
}

/**
 * One agent config inbox event the reconcile policy reads. The adapter supplies
 * the decoded row; the policy depends only on these fields.
 */
export interface AgentConfigReconcileEvent {
  readonly eventId: string;
  readonly _creationTime: number;
  readonly machineId: string;
  readonly chatroomId: string;
  readonly role: string;
  readonly agentType: string;
  readonly agentHarness: string;
  readonly model: string;
  readonly workingDir: string;
}

/** Maximum pending events acknowledged in parallel. */
const ACK_CONCURRENCY = 8;

/** Directory identity ignores surrounding whitespace and trailing slashes. */
function normalizeConfigDir(value: string): string {
  return value.trim().replace(/[/\\]+$/, '');
}

/** Roles are case-insensitive across the daemon; keys normalize to lowercase. */
export function configRoleKey(chatroomId: string, role: string): string {
  return `${chatroomId}:${role.toLowerCase()}`;
}

/**
 * Identity is the workspace slot, not the role: one machine can run the same
 * role in two directories with different configs, and neither may overwrite
 * the other's cached entry.
 */
export function configEntryKey(chatroomId: string, role: string, workingDir: string): string {
  return `${configRoleKey(chatroomId, role)}:${normalizeConfigDir(workingDir)}`;
}

/** Slot key for a read: an explicit directory, or the newest slot of the role. */
export function configSlotKey(
  latestSlotKeyByRole: ReadonlyMap<string, string>,
  chatroomId: string,
  role: string,
  workingDir: string | undefined
): string | undefined {
  return workingDir === undefined
    ? latestSlotKeyByRole.get(configRoleKey(chatroomId, role))
    : configEntryKey(chatroomId, role, workingDir);
}

/** Why an event must not shape local state; the service logs it and still acks. */
export type AgentConfigEventRejection = 'foreign-machine' | 'non-remote';

/**
 * Rejection reason for one event, or undefined when the event may shape local
 * state. A foreign machine wins over a non-remote agent type.
 */
export function selectAgentConfigEventRejection(
  event: Pick<AgentConfigReconcileEvent, 'machineId' | 'agentType'>,
  machineId: string
): AgentConfigEventRejection | undefined {
  if (event.machineId !== machineId) return 'foreign-machine';
  if (event.agentType !== 'remote') return 'non-remote';
  return undefined;
}

/** True when the event is newer than the slot revision already applied. */
export function supersedesSlotEvent(
  latestEventTime: number | undefined,
  eventTime: number
): boolean {
  return (latestEventTime ?? -Infinity) < eventTime;
}

/** True when an applied event also moves the role-only pointer to its slot. */
export function advancesRolePointer(eventTime: number, roleSlotTime: number | undefined): boolean {
  return eventTime > (roleSlotTime ?? -Infinity);
}

/** Config entry value one event writes into the config map. */
export function toAgentConfigEntry(event: AgentConfigReconcileEvent): AgentConfigEntry {
  return { agentHarness: event.agentHarness, model: event.model, workingDir: event.workingDir };
}

/** One pending event and the slot and role keys it holds pending. */
export interface AgentConfigBatchEntry<
  TEvent extends AgentConfigReconcileEvent = AgentConfigReconcileEvent,
> {
  readonly event: TEvent;
  readonly eventId: string;
  readonly configKey: string;
  readonly roleKey: string;
}

/**
 * Pending marks for one batch applied in `createdAt` order: every event is
 * marked pending before acknowledgement starts.
 */
export function planAgentConfigBatch<TEvent extends AgentConfigReconcileEvent>(
  events: readonly TEvent[]
): readonly AgentConfigBatchEntry<TEvent>[] {
  return events.map((event) => ({
    event,
    eventId: event.eventId,
    configKey: configEntryKey(event.chatroomId, event.role, event.workingDir),
    roleKey: configRoleKey(event.chatroomId, event.role),
  }));
}

/** Pending events acknowledged in parallel for a batch of `pendingCount`. */
export function ackWorkerCount(pendingCount: number): number {
  return Math.min(ACK_CONCURRENCY, pendingCount);
}

/** True when the service can schedule an acknowledgement retry timer. */
export function shouldScheduleAckRetry(state: {
  stopped: boolean;
  timerScheduled: boolean;
  stillPending: boolean;
}): boolean {
  return !state.stopped && !state.timerScheduled && state.stillPending;
}
