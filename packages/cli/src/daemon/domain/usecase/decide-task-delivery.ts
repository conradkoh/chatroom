/**
 * Task delivery policy for the agent work manager.
 *
 * The work manager keeps the queues, timers, recovery gates, and delivery
 * state. This module holds the pure decisions: when a role may reconcile, when
 * a task may be delivered, when an uncovered-turn nudge is skipped, and which
 * runtime config a started slot contributes to its delivery pass.
 */
import { isSlotRunning, isTurnPhaseIdle } from './check-agent-slot.js';
import { defaultNativeTurnPhase } from './native-turn-phase.js';
import type { AgentProcessSlotView } from '../entities/agent-process.js';
import { AGENT_SLOT_STATE } from '../entities/agent-slot.js';
import type { ActiveTaskStatus } from '../entities/assigned-task.js';

/** The runtime config a running slot contributes to its delivery pass. */
export interface DeliveryAgentConfig {
  readonly agentHarness: string;
  readonly model: string;
  readonly workingDir: string;
}

function isReconcileSlotState(slot: AgentProcessSlotView | undefined): boolean {
  if (slot === undefined) return false;
  if (slot.state === AGENT_SLOT_STATE.SPAWNING) return true;
  return slot.state === AGENT_SLOT_STATE.RUNNING && slot.pid !== undefined;
}

/** True when the role's agent slot can reconcile: spawning, or running with a pid, and no stop requested. */
export function canReconcileRole(
  stopRequested: boolean,
  slot: AgentProcessSlotView | undefined
): boolean {
  if (stopRequested) return false;
  return isReconcileSlotState(slot);
}

/** True while the role's local delivery state still holds this task. */
export function isDeliveringTask(activeTaskId: string | undefined, taskId: string): boolean {
  return activeTaskId === taskId;
}

/**
 * True when the role can reconcile and is not already delivering this task.
 * The inbox event and local handoff wake paths share this guard so they cannot
 * drift apart and inject the same task twice.
 */
export function canDeliverTask(args: {
  readonly stopRequested: boolean;
  readonly slot: AgentProcessSlotView | undefined;
  readonly activeTaskId: string | undefined;
  readonly taskId: string;
}): boolean {
  if (!canReconcileRole(args.stopRequested, args.slot)) return false;
  return !isDeliveringTask(args.activeTaskId, args.taskId);
}

/** Why an uncovered-turn nudge is skipped, or undefined when the nudge may run. */
export type UncoveredNudgeSkipReason =
  | 'slot_not_running'
  | 'pid_changed'
  | 'session_changed'
  | 'turn_not_idle'
  | 'stop_requested'
  | 'recovery_in_progress'
  | 'task_not_active'
  | 'task_not_in_inbox';

function nudgeSlotSkipReason(
  slot: AgentProcessSlotView | undefined,
  eventPid: number,
  eventHarnessSessionId: string | undefined
): UncoveredNudgeSkipReason | undefined {
  if (!slot || !isSlotRunning(slot.state)) return 'slot_not_running';
  return (
    nudgeIdentitySkipReason(slot, eventPid, eventHarnessSessionId) ?? nudgeTurnSkipReason(slot)
  );
}

function nudgeIdentitySkipReason(
  slot: AgentProcessSlotView,
  eventPid: number,
  eventHarnessSessionId: string | undefined
): UncoveredNudgeSkipReason | undefined {
  if (slot.pid !== eventPid) return 'pid_changed';
  if (slot.harnessSessionId !== eventHarnessSessionId) return 'session_changed';
  return undefined;
}

function nudgeTurnSkipReason(slot: AgentProcessSlotView): UncoveredNudgeSkipReason | undefined {
  return isTurnPhaseIdle(slot.nativeTurnPhase ?? defaultNativeTurnPhase())
    ? undefined
    : 'turn_not_idle';
}

function nudgeContextSkipReason(input: UncoveredNudgeInput): UncoveredNudgeSkipReason | undefined {
  if (input.stopRequested) return 'stop_requested';
  if (input.recoveryInProgress) return 'recovery_in_progress';
  if (input.activeTaskId !== input.taskId) return 'task_not_active';
  return nudgeInboxSkipReason(input.inboxStatus);
}

/** Every ActiveTaskStatus counts as in the inbox; only a missing entry skips the nudge. */
function nudgeInboxSkipReason(
  inboxStatus: ActiveTaskStatus | undefined
): UncoveredNudgeSkipReason | undefined {
  return inboxStatus === undefined ? 'task_not_in_inbox' : undefined;
}

/** Inputs that re-validate the nudge target under the delivery mutex. */
export interface UncoveredNudgeInput {
  readonly slot: AgentProcessSlotView | undefined;
  readonly eventPid: number;
  readonly eventHarnessSessionId: string | undefined;
  readonly stopRequested: boolean;
  readonly recoveryInProgress: boolean;
  readonly activeTaskId: string | undefined;
  readonly taskId: string;
  readonly inboxStatus: ActiveTaskStatus | undefined;
}

/** Re-validates the nudge target under the delivery mutex. */
export function uncoveredNudgeSkipReason(
  input: UncoveredNudgeInput
): UncoveredNudgeSkipReason | undefined {
  return (
    nudgeSlotSkipReason(input.slot, input.eventPid, input.eventHarnessSessionId) ??
    nudgeContextSkipReason(input)
  );
}

/** Identifies one harness session of one agent process. A new key re-arms the uncovered-turn nudge. */
export function sessionKeyFor(pid: number, harnessSessionId: string | undefined): string {
  return `${pid}:${harnessSessionId ?? 'none'}`;
}

function isRunningSlot(slot: AgentProcessSlotView): boolean {
  return slot.state === AGENT_SLOT_STATE.RUNNING && slot.pid !== undefined;
}

function hasCompleteConfig(
  slot: AgentProcessSlotView
): slot is AgentProcessSlotView & { harness: string; model: string; workingDir: string } {
  return slot.harness !== undefined && slot.model !== undefined && slot.workingDir !== undefined;
}

/** Config carried by the start event when its slot is running with a complete identity. */
export function agentConfigOverrideForSlot(
  slot: AgentProcessSlotView | undefined
): DeliveryAgentConfig | undefined {
  if (!slot || !isRunningSlot(slot) || !hasCompleteConfig(slot)) return undefined;
  return {
    agentHarness: slot.harness,
    model: slot.model,
    workingDir: slot.workingDir,
  };
}
