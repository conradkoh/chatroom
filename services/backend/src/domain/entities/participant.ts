/**
 * Domain Model: Participant
 *
 * Constants and helpers for participant record management.
 * Participant records track real-time agent connection state.
 */

/**
 * The `lastSeenAction` value set when an agent exits (crash or intentional).
 * Participant records are patched with this value instead of being deleted,
 * preserving `lastSeenAt` history for the UI.
 *
 * Consumers that list "active" participants must filter out records
 * with this action value.
 */
export const PARTICIPANT_EXITED_ACTION = 'exited';

/** Participant heartbeat action when a native harness session is ready for task injection. */
export const NATIVE_WAITING_ACTION = 'native:waiting';

/** Participant heartbeat action when a task has been injected into a native harness session. */
export const NATIVE_TASK_INJECTED_ACTION = 'native:task-injected';
/** Participant heartbeat when get-next-task loop is listening. */
export const GET_NEXT_TASK_STARTED_ACTION = 'get-next-task:started';
export const GET_NEXT_TASK_STOPPED_ACTION = 'get-next-task:stopped';

/**
 * Returns true if the participant is in an active (non-exited) state.
 * Use this to filter participant lists for routing, handoff, and queue promotion.
 */
export function isActiveParticipant(participant: {
  lastSeenAction?: string | null | undefined;
}): boolean {
  return participant.lastSeenAction !== PARTICIPANT_EXITED_ACTION;
}
