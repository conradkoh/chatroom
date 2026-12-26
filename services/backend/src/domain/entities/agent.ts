/**
 * Domain Model: Agent
 *
 * Core domain types for agent management. These represent the fundamental
 * concepts in the agent domain — harness types, agent configuration types,
 * command types, and model resolution sources.
 *
 * Each type follows the multi-shape pattern: a single source of truth
 * (as-const tuple) drives the type, enum-like object, Convex validator,
 * and runtime guard. All validators are built via the `toLiteralValidators`
 * helper to preserve precise literal-union types through `v.union(...)`.
 *
 * @see docs/conventions/domain-models.md
 *
 * These are NOT DTOs or intermediate types. They represent the shared
 * vocabulary used across all agent-related use cases.
 */

import { v } from 'convex/values';

import { toLiteralValidators } from './_shared/v-literals-of';

// ─── Agent Harness ───────────────────────────────────────────────────────────

/**
 * Supported agent harness types: the SDK-backed harnesses the daemon runs in-process.
 *
 * A harness is the execution environment that hosts the AI agent.
 */
export const AGENT_HARNESSES = [
  'opencode-sdk',
  'pi-sdk',
  'cursor-sdk',
  'claude-sdk',
  'codex-sdk',
  'antigravity-sdk',
  'deepseek-sdk',
] as const;

/** The type of agent harness used to run an agent process. */
export type AgentHarness = (typeof AGENT_HARNESSES)[number];

/** Enum-like object: AgentHarnessEnum['cursor-sdk'] === 'cursor-sdk', etc. */
export const AgentHarnessEnum = Object.fromEntries(AGENT_HARNESSES.map((h) => [h, h])) as {
  readonly [K in AgentHarness]: K;
};

/** Convex validator for agent harness types. */
export const agentHarnessValidator = v.union(...toLiteralValidators(AGENT_HARNESSES));

/** Runtime type guard. */
export const isAgentHarness = (value: unknown): value is AgentHarness =>
  (AGENT_HARNESSES as readonly string[]).includes(value as string);

/**
 * Harnesses that run direct-harness sessions only. Main-room agent controls must not
 * offer them, and main-room spawn and turn resume refuse them with the refusal text below.
 */
// fallow-ignore-next-line unused-export
export const MAIN_ROOM_EXCLUDED_HARNESSES = ['deepseek-sdk'] as const;

/** Refusal text for main-room start and main-room turn resume of a direct-harness-only harness. */
export const DIRECT_HARNESS_ONLY_REFUSAL =
  'DeepSeek (SDK) is available for direct-harness sessions only. Main-room agents are not supported.';

/** True when `harness` runs direct-harness sessions only. Kept private: callers use the filters. */
function isDirectHarnessOnlyHarness(harness: string): boolean {
  return (MAIN_ROOM_EXCLUDED_HARNESSES as readonly string[]).includes(harness);
}

/** True when `harness` can configure a main-room agent. */
export function isMainRoomHarness(harness: AgentHarness): boolean {
  return !isDirectHarnessOnlyHarness(harness);
}

/** Keep the harnesses that can configure a main-room agent, in input order. */
export function filterMainRoomHarnesses<T extends AgentHarness>(harnesses: readonly T[]): T[] {
  return harnesses.filter(isMainRoomHarness);
}

/** Keep the reported harnesses that main-room agents cannot use, in input order. */
export function filterDirectHarnessOnlyHarnesses<T extends AgentHarness>(
  harnesses: readonly T[]
): T[] {
  return harnesses.filter(isDirectHarnessOnlyHarness);
}

/**
 * State that direct-harness-only harnesses are installed and name their limit.
 * Return null when `displayNames` is empty. Omit `machineName` to say "this machine".
 */
export function directHarnessOnlyInstalledNotice(
  displayNames: readonly string[],
  machineName?: string
): string | null {
  if (displayNames.length === 0) return null;
  const where = machineName ?? 'this machine';
  const names = displayNames.join(', ');
  const verb = displayNames.length === 1 ? 'is' : 'are';
  return `${names} ${verb} installed on ${where} and ${verb} available for direct-harness sessions only.`;
}

/**
 * Detected harness version info from a machine's installed toolchain.
 */
export interface HarnessVersionInfo {
  /** Full version string (e.g. "1.2.3") */
  version: string;
  /** Major version number for compatibility gating */
  major: number;
}

// ─── Agent Type ──────────────────────────────────────────────────────────────

/**
 * How an agent is managed in the system.
 *
 * - `remote`: Machine-managed agent, started/stopped via machine daemon commands
 * - `custom`: User-managed agent, not controlled by the platform
 */
export const AGENT_TYPES = ['remote', 'custom'] as const;

export type AgentType = (typeof AGENT_TYPES)[number];

export const AgentTypeEnum = Object.fromEntries(AGENT_TYPES.map((t) => [t, t])) as {
  readonly [K in AgentType]: K;
};

export const agentTypeValidator = v.union(...toLiteralValidators(AGENT_TYPES));

export const isAgentType = (value: unknown): value is AgentType =>
  (AGENT_TYPES as readonly string[]).includes(value as string);

// ─── Command Types ───────────────────────────────────────────────────────────

/**
 * Types of commands that can be dispatched to a machine daemon.
 */
export const MACHINE_COMMAND_TYPES = ['start-agent', 'restart-agent', 'ping', 'status'] as const;

export type MachineCommandType = (typeof MACHINE_COMMAND_TYPES)[number];

export const MachineCommandTypeEnum = Object.fromEntries(
  MACHINE_COMMAND_TYPES.map((c) => [c, c])
) as { readonly [K in MachineCommandType]: K };

export const machineCommandTypeValidator = v.union(...toLiteralValidators(MACHINE_COMMAND_TYPES));

export const isMachineCommandType = (value: unknown): value is MachineCommandType =>
  (MACHINE_COMMAND_TYPES as readonly string[]).includes(value as string);

/**
 * Status of a machine command in its lifecycle.
 */
export const MACHINE_COMMAND_STATUSES = ['pending', 'completed', 'failed'] as const;

export type MachineCommandStatus = (typeof MACHINE_COMMAND_STATUSES)[number];

export const MachineCommandStatusEnum = Object.fromEntries(
  MACHINE_COMMAND_STATUSES.map((s) => [s, s])
) as { readonly [K in MachineCommandStatus]: K };

export const machineCommandStatusValidator = v.union(
  ...toLiteralValidators(MACHINE_COMMAND_STATUSES)
);

export const isMachineCommandStatus = (value: unknown): value is MachineCommandStatus =>
  (MACHINE_COMMAND_STATUSES as readonly string[]).includes(value as string);

// ─── Agent Reason Types ───────────────────────────────────────────────────────
//
// Single source of truth for all agent start/stop reasons.
// Uses actor-prefixed dot notation: <actor>.<action>
//
// Actors:
//   user      — human-initiated via UI or CLI
//   platform  — server-side automation (task activation, team switch)
//   daemon    — machine daemon lifecycle (respawn)

/**
 * Canonical wire-stable codes for why an agent starts.
 *
 * Values are serialized in agent.requestStart events and must not be renamed.
 */
export const AgentStartReasonCode = {
  /** User explicitly started the agent through the UI or CLI. */
  USER_START: 'user.start',
  /** User restarted the agent; in-flight task delivery is reset. */
  USER_RESTART: 'user.restart',
  /** User explicitly spawned an agent with a manual configuration. */
  USER_MANUAL_SPAWN: 'user.manual_spawn',
  /** Daemon nudged an agent while monitoring task/lifecycle state. */
  PLATFORM_TASK_MONITOR_NUDGE: 'platform.task_monitor_nudge',
  /** Starts a fresh agent/session before native task injection. */
  PLATFORM_TASK_START_IN_NEW_SESSION: 'platform.task_start_in_new_session',
  /** Wakes an agent to deliver an active pending task. */
  PLATFORM_PENDING_TASK_WAKE: 'platform.pending_task_wake',
  /** @deprecated Historical value only; no longer emitted. */
  PLATFORM_AUTO_RESTART_ON_NEW_CONTEXT: 'platform.auto_restart_on_new_context',
  /** Starts target-team agents after a chatroom team change. */
  PLATFORM_TEAM_SWITCH: 'platform.team_switch',
  /** Test-only start reason. */
  TEST: 'test',
} as const;

export type AgentStartReason = (typeof AgentStartReasonCode)[keyof typeof AgentStartReasonCode];

export const AGENT_START_REASONS = [
  AgentStartReasonCode.USER_START,
  AgentStartReasonCode.USER_RESTART,
  AgentStartReasonCode.USER_MANUAL_SPAWN,
  AgentStartReasonCode.PLATFORM_TASK_MONITOR_NUDGE,
  AgentStartReasonCode.PLATFORM_TASK_START_IN_NEW_SESSION,
  AgentStartReasonCode.PLATFORM_PENDING_TASK_WAKE,
  AgentStartReasonCode.PLATFORM_AUTO_RESTART_ON_NEW_CONTEXT,
  AgentStartReasonCode.PLATFORM_TEAM_SWITCH,
  AgentStartReasonCode.TEST,
] as const;

/**
 * Reasons owned by the local daemon rather than backend agent-start events.
 * These must not be added to the backend AgentStartReason validator.
 */
export const DaemonStartReasonCode = {
  /** Respawn after the daemon replaces an agent process. */
  RESPAWN: 'daemon.respawn',
} as const;

export type DaemonStartReason = (typeof DaemonStartReasonCode)[keyof typeof DaemonStartReasonCode];
export type AgentProcessStartReason = AgentStartReason | DaemonStartReason;
export type AutonomousDaemonWakeReason =
  | typeof AgentStartReasonCode.PLATFORM_PENDING_TASK_WAKE
  | typeof AgentStartReasonCode.PLATFORM_TASK_MONITOR_NUDGE;

export const agentStartReasonValidator = v.union(...toLiteralValidators(AGENT_START_REASONS));

export const isAgentStartReason = (value: unknown): value is AgentStartReason =>
  (AGENT_START_REASONS as readonly string[]).includes(value as string);

/** User-initiated starts that supersede inflight stop commands (backend). */
// fallow-ignore-next-line unused-export
export const USER_EXPLICIT_START_REASONS = [
  AgentStartReasonCode.USER_START,
  AgentStartReasonCode.USER_RESTART,
] as const;
export type UserExplicitStartReason = (typeof USER_EXPLICIT_START_REASONS)[number];
// fallow-ignore-next-line unused-export
export const isUserExplicitStart = (reason: AgentStartReason): reason is UserExplicitStartReason =>
  (USER_EXPLICIT_START_REASONS as readonly string[]).includes(reason);

/** Daemon start reasons that clear local stop intent before spawning. */
// fallow-ignore-next-line unused-export
export const EXPLICIT_DAEMON_START_REASONS = [
  ...USER_EXPLICIT_START_REASONS,
  AgentStartReasonCode.USER_MANUAL_SPAWN,
  AgentStartReasonCode.PLATFORM_TASK_START_IN_NEW_SESSION,
  DaemonStartReasonCode.RESPAWN,
] as const;
export type ExplicitDaemonStartReason = (typeof EXPLICIT_DAEMON_START_REASONS)[number];
export const isExplicitDaemonStart = (
  reason: AgentProcessStartReason
): reason is ExplicitDaemonStartReason =>
  (EXPLICIT_DAEMON_START_REASONS as readonly string[]).includes(reason);

/** Autonomous daemon wakes may use a live slot but cannot create an agent process. */
export const isAutonomousDaemonWake = (
  reason: AgentProcessStartReason
): reason is AutonomousDaemonWakeReason =>
  reason === AgentStartReasonCode.PLATFORM_PENDING_TASK_WAKE ||
  reason === AgentStartReasonCode.PLATFORM_TASK_MONITOR_NUDGE;

/**
 * Why an agent was stopped. Used by daemon stop intents and the
 * `agent.exited` stopReason field.
 *
 * - `user.stop`: User explicitly stopped the agent via UI or CLI
 * - `platform.dedup`: Agent stopped to deduplicate roles (another agent took over)
 * - `platform.team_switch`: Agent stopped because the chatroom's team was changed (no auto-restart)
 * - `daemon.respawn`: Daemon killed agent to spawn a fresh instance
 * - `daemon.shutdown`: Daemon process shutting down (SIGINT/SIGTERM/SIGHUP) — all agents stopped
 * - `platform.ephemeral_task_complete`: Ephemeral enhancer capacity released after task completion
 * - `platform.task_cancelled`: The active task was cancelled and the agent work was interrupted
 * - `test`: Used in integration and unit tests only
 */
export const AGENT_STOP_REASONS = [
  'user.stop',
  'user.restart',
  'platform.dedup',
  'platform.team_switch',
  'platform.task_monitor_nudge',
  'platform.task_start_in_new_session',
  'daemon.respawn',
  'daemon.shutdown',
  'daemon.stop_timeout',
  'platform.ephemeral_task_complete',
  'platform.task_cancelled',
  'test',
] as const;

export type AgentStopReason = (typeof AGENT_STOP_REASONS)[number];

export const AGENT_POST_STOP_DESIRED_STATES = ['running', 'stopped'] as const;
export type AgentPostStopDesiredState = (typeof AGENT_POST_STOP_DESIRED_STATES)[number];

export const agentPostStopDesiredStateValidator = v.union(
  v.literal('running'),
  v.literal('stopped')
);

export const isAgentPostStopDesiredState = (value: unknown): value is AgentPostStopDesiredState =>
  (AGENT_POST_STOP_DESIRED_STATES as readonly string[]).includes(value as string);

export const AgentStopReasonEnum = Object.fromEntries(AGENT_STOP_REASONS.map((r) => [r, r])) as {
  readonly [K in AgentStopReason]: K;
};

// ─── Model Source ────────────────────────────────────────────────────────────

/**
 * Where the agent's AI model was resolved from.
 *
 * - `team_config`: From the team-level agent configuration
 * - `none`: No model configured
 */
export const MODEL_SOURCES = ['team_config', 'none'] as const;

export type ModelSource = (typeof MODEL_SOURCES)[number];

export const ModelSourceEnum = Object.fromEntries(MODEL_SOURCES.map((s) => [s, s])) as {
  readonly [K in ModelSource]: K;
};

export const modelSourceValidator = v.union(...toLiteralValidators(MODEL_SOURCES));

export const isModelSource = (value: unknown): value is ModelSource =>
  (MODEL_SOURCES as readonly string[]).includes(value as string);
