/** Environment override that enables the same-machine local handoff wake. */
const LOCAL_HANDOFF_WAKE_ENV = 'CHATROOM_LOCAL_HANDOFF_WAKE';
const ENABLED_VALUES = new Set(['1', 'true', 'yes', 'on']);

/**
 * Resolves the Phase 2 local handoff wake flag. Default off: only an explicit
 * truthy value enables the in-process target wake. The Convex inbox wake stays
 * active in both modes.
 */
export function resolveLocalHandoffWake(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env[LOCAL_HANDOFF_WAKE_ENV];
  return value !== undefined && ENABLED_VALUES.has(value.trim().toLowerCase());
}
