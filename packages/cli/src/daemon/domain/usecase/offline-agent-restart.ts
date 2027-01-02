/**
 * Offline-agent watcher policy.
 *
 * The work manager keeps the per-role ladders, timers, and subscriptions. This
 * module holds the pure decisions: which stop intents block a restart, which
 * local task qualifies the role, and whether one attempt may start the agent.
 */
import type { AgentConfigEntry, AgentConfigState } from './reconcile-agent-config-inbox.js';
import type { AgentProcessSlotView } from '../entities/agent-process.js';
import { AGENT_SLOT_STATE, isAgentSlotStarted } from '../entities/agent-slot.js';
import type { AgentStopReason } from '../entities/agent-stop-reason.js';
import { isActiveTaskStatus, type AssignedTask } from '../entities/assigned-task.js';

/** Stop reasons directed by the user or platform. The offline watcher must not restart past them. */
// fallow-ignore-next-line unused-export
export const DIRECTED_STOP_REASONS = [
  'user.stop',
  'user.restart',
  'platform.team_switch',
  'platform.task_cancelled',
  'platform.ephemeral_task_complete',
  'daemon.shutdown',
] as const satisfies readonly AgentStopReason[];

/** True for a stop intent that blocks the offline-agent watcher. */
// fallow-ignore-next-line unused-export
export function isDirectedStopReason(reason: string | undefined): boolean {
  return reason !== undefined && (DIRECTED_STOP_REASONS as readonly string[]).includes(reason);
}

/** Why a held stop blocks the watcher restart, or undefined when no stop blocks it. */
export function offlineRestartStopBlockReason(args: {
  readonly stopRequested: boolean | undefined;
  readonly expectedStopReason: string | undefined;
  readonly chatroomStopScopeActive: boolean;
}): string | undefined {
  if (args.chatroomStopScopeActive) return 'chatroom_stop_scope';
  if (args.stopRequested === true && isDirectedStopReason(args.expectedStopReason)) {
    return `directed_stop:${args.expectedStopReason}`;
  }
  return undefined;
}

/** The first active, non-parked local task that qualifies the role for a restart. */
export function selectOfflineRestartTask(args: {
  readonly tasks: readonly AssignedTask[];
  readonly machineId: string;
  readonly isParked: (taskId: string) => boolean;
}): AssignedTask | undefined {
  return args.tasks.find(
    (task) =>
      task.agentConfig.machineId === args.machineId &&
      isActiveTaskStatus(task.status) &&
      !args.isParked(task.taskId)
  );
}

/** Whether the applied configuration permits a start, must wait, or ends the ladder. */
export type OfflineRestartConfigDecision =
  | {
      readonly kind: 'start';
      readonly agentHarness: string;
      readonly model: string;
      readonly workingDir: string;
    }
  | { readonly kind: 'wait'; readonly reason: 'config_syncing' }
  | { readonly kind: 'end'; readonly reason: 'config_absent' | 'config_missing' };

type SlotConfigView = Pick<AgentProcessSlotView, 'harness' | 'model' | 'workingDir'>;

function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value.length > 0 ? value : undefined;
}

const SLOT_CONFIG_KEYS = {
  agentHarness: 'harness',
  model: 'model',
  workingDir: 'workingDir',
} as const;

function pickConfigString(
  config: AgentConfigEntry | undefined,
  slot: SlotConfigView | undefined,
  key: keyof typeof SLOT_CONFIG_KEYS
): string | undefined {
  return nonEmpty(config?.[key]) ?? nonEmpty(slot?.[SLOT_CONFIG_KEYS[key]]);
}

/**
 * Resolve the start configuration for one attempt: applied configuration first,
 * slot values as fallback. `syncing` waits; `absent` ends the ladder.
 */
// fallow-ignore-next-line unused-export, complexity
export function decideOfflineRestartConfig(input: {
  readonly slot: SlotConfigView | undefined;
  readonly config: AgentConfigEntry | undefined;
  readonly configState: AgentConfigState | undefined;
}): OfflineRestartConfigDecision {
  if (input.configState === 'syncing') return { kind: 'wait', reason: 'config_syncing' };
  if (input.configState === 'absent') return { kind: 'end', reason: 'config_absent' };
  const agentHarness = pickConfigString(input.config, input.slot, 'agentHarness');
  const model = pickConfigString(input.config, input.slot, 'model');
  const workingDir = pickConfigString(input.config, input.slot, 'workingDir');
  if (agentHarness === undefined || model === undefined || workingDir === undefined) {
    return { kind: 'end', reason: input.config ? 'config_missing' : 'config_absent' };
  }
  return { kind: 'start', agentHarness, model, workingDir };
}

/** Inputs that re-validate one offline restart attempt immediately before it starts. */
export interface OfflineRestartAttemptInput {
  readonly slot: AgentProcessSlotView | undefined;
  readonly chatroomStopScopeActive: boolean;
  readonly recoveryInProgress: boolean;
  readonly otherRestartPending: boolean;
  readonly tasks: readonly AssignedTask[];
  readonly machineId: string;
  readonly isParked: (taskId: string) => boolean;
  readonly config: AgentConfigEntry | undefined;
  readonly configState: AgentConfigState | undefined;
}

/** Outcome of the pre-attempt guard check. */
export type OfflineRestartAttemptDecision =
  | {
      readonly kind: 'start';
      readonly taskId: string;
      readonly agentHarness: string;
      readonly model: string;
      readonly workingDir: string;
    }
  | { readonly kind: 'wait'; readonly reason: string }
  | { readonly kind: 'end'; readonly reason: string };

type AttemptGuardDecision = OfflineRestartAttemptDecision | undefined;

// fallow-ignore-next-line complexity
function stopAndRecoveryGuard(input: OfflineRestartAttemptInput): AttemptGuardDecision {
  const blockReason = offlineRestartStopBlockReason({
    stopRequested: input.slot?.stopRequested,
    expectedStopReason: input.slot?.expectedStopReason,
    chatroomStopScopeActive: input.chatroomStopScopeActive,
  });
  if (blockReason !== undefined) return { kind: 'end', reason: blockReason };
  if (input.recoveryInProgress) return { kind: 'wait', reason: 'recovery_in_progress' };
  return undefined;
}

// fallow-ignore-next-line complexity
function slotStateGuard(input: OfflineRestartAttemptInput): AttemptGuardDecision {
  if (input.otherRestartPending) return { kind: 'end', reason: 'respawn_retry_pending' };
  const slot = input.slot;
  if (slot === undefined) return undefined;
  if (isAgentSlotStarted(slot)) return { kind: 'end', reason: 'agent_running' };
  if (slot.state === AGENT_SLOT_STATE.SPAWNING) return { kind: 'wait', reason: 'slot_spawning' };
  if (slot.state === AGENT_SLOT_STATE.STOPPING) return { kind: 'wait', reason: 'slot_stopping' };
  return undefined;
}

/**
 * Re-check every offline-restart guard. `end` stops the ladder; `wait` schedules
 * the next attempt; `start` proceeds with the returned configuration and task.
 */
// fallow-ignore-next-line complexity
export function decideOfflineRestartAttempt(
  input: OfflineRestartAttemptInput
): OfflineRestartAttemptDecision {
  const stopGuard = stopAndRecoveryGuard(input);
  if (stopGuard !== undefined) return stopGuard;
  const slotGuard = slotStateGuard(input);
  if (slotGuard !== undefined) return slotGuard;
  const task = selectOfflineRestartTask({
    tasks: input.tasks,
    machineId: input.machineId,
    isParked: input.isParked,
  });
  if (!task) return { kind: 'end', reason: 'no_qualifying_task' };
  const config = decideOfflineRestartConfig({
    slot: input.slot,
    config: input.config,
    configState: input.configState,
  });
  if (config.kind !== 'start') return config;
  return {
    kind: 'start',
    taskId: task.taskId,
    agentHarness: config.agentHarness,
    model: config.model,
    workingDir: config.workingDir,
  };
}
