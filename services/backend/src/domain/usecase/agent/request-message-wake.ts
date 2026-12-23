import { resolveMessageWakeTarget } from './message-wake-target';
import { isMachineOwnedByUser } from './room-owner-machine';
import { findTeamSwitchStop } from './team-switch-stop';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { enqueueMachineCommand } from '../machine/enqueue-machine-command';

export interface MessageWakeResult {
  machineId: string;
  commandId: Id<'chatroom_machineCommandInbox'>;
  roles: string[];
}

/**
 * Wakes the configured roles of one room on its routing machine.
 *
 * Convex appends one `agent_wake` action to the machine's ordered action
 * stream for every configured role. The daemon decides per role whether to
 * start or skip from its applied configuration and local slots. Convex reads
 * no daemon-fed status projection to pick the wake set.
 *
 * Returns null when the room has no owner, no active team, no primary
 * workspace, an unowned routing machine, or an outstanding team-switch stop.
 */
export async function requestMessageWake(
  ctx: MutationCtx,
  args: { chatroomId: Id<'chatroom_rooms'> }
): Promise<MessageWakeResult | null> {
  const target = await resolveMessageWakeTarget(ctx, args.chatroomId);
  if (!target || target.roles.length === 0) return null;
  // A room that still owes a team-switch stop must not wake the old team.
  if (await findTeamSwitchStop(ctx, { chatroomId: args.chatroomId })) return null;
  // Only the room owner's machine may receive a wake action.
  if (
    !(await isMachineOwnedByUser(ctx, {
      machineId: target.workspace.machineId,
      ownerId: target.ownerId,
    }))
  ) {
    return null;
  }
  const commandId = await enqueueMachineCommand(ctx, {
    machineId: target.workspace.machineId,
    command: {
      type: 'agent_wake',
      chatroomId: args.chatroomId,
      workspaceId: target.workspace._id,
      workingDir: target.workspace.workingDir,
      roles: target.roles,
    },
  });
  return { machineId: target.workspace.machineId, commandId, roles: target.roles };
}
