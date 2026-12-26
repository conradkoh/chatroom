/**
 * `team_switch` action — reassigns this machine's in-flight tasks.
 *
 * Convex routes a team switch through the action stream with the new team entry
 * point. The daemon owns task state, so it reassigns its local in-flight tasks
 * to the entry point and publishes one `pending` projection fact per task with
 * `assignedTo`.
 */
import { formatTimestamp } from '../../../utils/format-timestamp.js';

/** Task-service surface the team-switch action uses. */
export interface TeamSwitchCommandDeps {
  /** Reassigns local tasks and returns the reassigned task ids. */
  reassignTasksOnTeamSwitch: (args: {
    chatroomId: string;
    entryPointRole: string;
  }) => readonly string[];
  readonly log?: ((message: string) => void) | undefined;
}

/** Fields one `team_switch` action carries. */
export interface TeamSwitchCommandEvent {
  chatroomId: string;
  entryPointRole: string;
}

export function teamSwitchCommand(
  deps: TeamSwitchCommandDeps,
  event: TeamSwitchCommandEvent
): void {
  const reassigned = deps.reassignTasksOnTeamSwitch({
    chatroomId: event.chatroomId,
    entryPointRole: event.entryPointRole,
  });
  const log = deps.log ?? console.log;
  log(
    `[${formatTimestamp()}] team_switch chatroom=${event.chatroomId} entryPoint=${event.entryPointRole} reassigned=${reassigned.length}`
  );
}
