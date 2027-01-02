// fallow-ignore-file duplicate-export
/**
 * Pure agent start-reason vocabulary.
 *
 * Mirrors the backend wire values so the daemon can use them without importing
 * the backend. The values are serialized in agent start events and must not change.
 */

export const AgentStartReasonCode = {
  USER_START: 'user.start',
  USER_RESTART: 'user.restart',
  USER_MANUAL_SPAWN: 'user.manual_spawn',
  PLATFORM_TASK_MONITOR_NUDGE: 'platform.task_monitor_nudge',
  PLATFORM_TASK_START_IN_NEW_SESSION: 'platform.task_start_in_new_session',
  PLATFORM_PENDING_TASK_WAKE: 'platform.pending_task_wake',
  PLATFORM_AUTO_RESTART_ON_NEW_CONTEXT: 'platform.auto_restart_on_new_context',
  PLATFORM_TEAM_SWITCH: 'platform.team_switch',
  TEST: 'test',
} as const;

export type AgentStartReason = (typeof AgentStartReasonCode)[keyof typeof AgentStartReasonCode];

/** Reasons owned by the local daemon rather than the backend agent-start events. */
export const DaemonStartReasonCode = {
  RESPAWN: 'daemon.respawn',
  OFFLINE_RESTART: 'daemon.offline_restart',
} as const;

export type DaemonStartReason = (typeof DaemonStartReasonCode)[keyof typeof DaemonStartReasonCode];

export type AgentProcessStartReason = AgentStartReason | DaemonStartReason;
