/**
 * Task delivery policy for the agent work manager.
 *
 * The work manager keeps the queues, timers, recovery gates, and delivery
 * state. This module holds the pure decisions: when a role may reconcile, when
 * a task may be delivered, when an uncovered-turn nudge is skipped, and which
 * runtime config a started slot contributes to its delivery pass.
 */
import { isSlotRunning, isTurnPhaseIdle } from './check-agent-slot.js';
import { AGENT_SLOT_STATE, type AgentSlotState } from '../entities/agent-slot.js';
import { ACTIVE_TASK_STATUSES } from '../entities/assigned-task.js';
import type { NativeTurnPhase } from '../entities/native-turn-phase.js';

/** The slot fields a delivery decision reads. */
export interface DeliverySlotView {
  readonly state: AgentSlotState;
  readonly pid?: number | undefined;
  readonly harnessSessionId?: string | undefined;
  readonly nativeTurnPhase?: NativeTurnPhase | undefined;
}

/** The runtime config a running slot contributes to its delivery pass. */
export interface DeliveryAgentConfig {
  readonly agentHarness: string;
  readonly model: string;
  readonly workingDir: string;
}

/** True when the role's agent slot can reconcile: spawning, or running with a pid, and no stop requested. */
export function canReconcileRole(
  stopRequested: boolean,
  slot: DeliverySlotView | undefined
): boolean {
  if (stopRequested) return false;
  return (
    slot?.state === AGENT_SLOT_STATE.SPAWNING ||
    (slot?.state === AGENT_SLOT_STATE.RUNNING && slot.pid !== undefined)
  );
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
  readonly slot: DeliverySlotView | undefined;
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

/** Re-validates the nudge target under the delivery mutex. */
export function uncoveredNudgeSkipReason(input: {
  readonly slot: DeliverySlotView | undefined;
  readonly eventPid: number;
  readonly eventHarnessSessionId: string | undefined;
  readonly stopRequested: boolean;
  readonly recoveryInProgress: boolean;
  readonly activeTaskId: string | undefined;
  readonly taskId: string;
  readonly inboxStatus: string | undefined;
}): UncoveredNudgeSkipReason | undefined {
  const { slot } = input;
  if (!slot || !isSlotRunning(slot.state)) return 'slot_not_running';
  if (slot.pid !== input.eventPid) return 'pid_changed';
  if (slot.harnessSessionId !== input.eventHarnessSessionId) return 'session_changed';
  if (!isTurnPhaseIdle(slot.nativeTurnPhase ?? 'idle')) return 'turn_not_idle';
  if (input.stopRequested) return 'stop_requested';
  if (input.recoveryInProgress) return 'recovery_in_progress';
  if (input.activeTaskId !== input.taskId) return 'task_not_active';
  if (
    input.inboxStatus === undefined ||
    !(ACTIVE_TASK_STATUSES as readonly string[]).includes(input.inboxStatus)
  ) {
    return 'task_not_in_inbox';
  }
  return undefined;
}

/** Identifies one harness session of one agent process. A new key re-arms the uncovered-turn nudge. */
export function sessionKeyFor(pid: number, harnessSessionId: string | undefined): string {
  return `${pid}:${harnessSessionId ?? 'none'}`;
}

/** Config carried by the start event when its slot is running with a complete identity. */
export function agentConfigOverrideForSlot(
  slot:
    | (DeliverySlotView & {
        readonly harness?: string | undefined;
        readonly model?: string | undefined;
        readonly workingDir?: string | undefined;
      })
    | undefined
): DeliveryAgentConfig | undefined {
  if (
    slot?.state !== AGENT_SLOT_STATE.RUNNING ||
    slot.pid === undefined ||
    slot.harness === undefined ||
    slot.model === undefined ||
    slot.workingDir === undefined
  ) {
    return undefined;
  }
  return {
    agentHarness: slot.harness,
    model: slot.model,
    workingDir: slot.workingDir,
  };
}
