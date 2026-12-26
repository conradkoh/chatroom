/**
 * Pure agent stop-reason vocabulary.
 *
 * Mirrors the backend wire values used by daemon stop intents and the
 * `agent.exited` stopReason field. The values must not change.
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
