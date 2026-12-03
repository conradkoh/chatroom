import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { MACHINE_COMMAND_TTL_MS, type MachineCommandPayload } from '../../entities/machine-command';
import { assertTeamSwitchStopComplete } from '../agent/team-switch-stop';

/**
 * Deadline sentinel for a marked team-switch stop. It is the maximum safe
 * integer so neither deadline-driven deletion nor a claim lease clamp can ever
 * expire the barrier. Physical completion is driven by the shutdown fact.
 */
// fallow-ignore-next-line unused-export
export const TEAM_SWITCH_STOP_DEADLINE = Number.MAX_SAFE_INTEGER;

export interface EnqueueMachineCommandInput {
  machineId: string;
  command: MachineCommandPayload;
  now?: number | undefined;
  /** Marks a room-wide team-switch stop. Only valid on a matching `agent.stop`. */
  teamSwitchChatroomId?: Id<'chatroom_rooms'>;
}

// fallow-ignore-next-line complexity
function assertMarkedCommandIsRoomWideStop(input: EnqueueMachineCommandInput): void {
  if (input.teamSwitchChatroomId === undefined) return;
  const command = input.command;
  const valid =
    command.type === 'agent.stop' &&
    command.chatroomId === input.teamSwitchChatroomId &&
    command.role === undefined &&
    command.workingDir === undefined;
  if (!valid) {
    throw new Error(
      'teamSwitchChatroomId is only valid on a room-wide agent.stop for the same room'
    );
  }
}

/** Insert a pending command, deriving its deadline from the command type. */
// fallow-ignore-next-line complexity
export async function enqueueMachineCommand(ctx: MutationCtx, input: EnqueueMachineCommandInput) {
  // Every new start/restart for a room has to cross the same durable barrier as
  // the switch itself. Checking here covers non-bulk callers too.
  if (input.command.type === 'agent.requestStart' || input.command.type === 'agent.restart') {
    await assertTeamSwitchStopComplete(ctx, input.command.chatroomId);
  }
  assertMarkedCommandIsRoomWideStop(input);
  const now = input.now ?? Date.now();
  const deadline =
    input.teamSwitchChatroomId !== undefined
      ? TEAM_SWITCH_STOP_DEADLINE
      : now + MACHINE_COMMAND_TTL_MS[input.command.type];
  return await ctx.db.insert('chatroom_machineCommandInbox', {
    machineId: input.machineId,
    command: input.command,
    createdAt: now,
    deadline,
    attemptCount: 0,
    status: 'pending',
    ...(input.teamSwitchChatroomId === undefined
      ? {}
      : { teamSwitchChatroomId: input.teamSwitchChatroomId }),
  });
}
