import type { Id } from '../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../convex/_generated/server';

export interface OnAgentExitedArgs {
  chatroomId: Id<'chatroom_rooms'>;
  role: string;
  stopReason?: string | undefined;
  agentHarness?: string | undefined;
}

/**
 * Handles the `agent.exited` event (backend side).
 *
 * The backend does not infer task-state transitions from agent exits. In-flight
 * task recovery is daemon-owned: the daemon releases the tasks it tracks
 * through the scoped turn-failure and shutdown paths.
 *
 * Team-switch reassignment is daemon-owned too: updateTeam enqueues a
 * `team_switch` action on the action stream and the daemon reassigns its
 * in-flight tasks to the new entry point, projecting the new assignee.
 */
export async function onAgentExited(_ctx: MutationCtx, _args: OnAgentExitedArgs): Promise<void> {
  // No backend task-state effect: exits are observed by the daemon.
}
