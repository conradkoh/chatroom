import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import {
  MACHINE_COMMAND_STOP_DEADLINE,
  MACHINE_COMMAND_TTL_MS,
  type MachineCommandPayload,
} from '../../entities/machine-command';
import { assertTeamSwitchStopComplete } from '../agent/team-switch-stop';

/**
 * Deadline sentinel alias for a marked team-switch stop. It shares the ordinary
 * stop sentinel so neither deadline-driven deletion nor a claim lease clamp can
 * ever expire the barrier. Physical completion is driven by the shutdown fact.
 */
// fallow-ignore-next-line unused-export
export const TEAM_SWITCH_STOP_DEADLINE = MACHINE_COMMAND_STOP_DEADLINE;

/**
 * The stop payload a marked team switch may carry: a room-wide stop with no
 * per-agent targeting. Role, directory and workspace are prohibited with
 * optional `never` members so a marked command cannot smuggle a partial scope
 * into the inbox. `finalizeChatroom` stays for protocol compatibility.
 */
type MarkableRoomStop = Omit<
  Extract<MachineCommandPayload, { type: 'agent.stop' }>,
  'role' | 'workingDir' | 'workspaceId'
> & { role?: never; workingDir?: never; workspaceId?: never };

/**
 * Enqueue input. A team-switch marker is only statically allowed on a room-wide
 * stop; every other command must omit the marker. The runtime assertion still
 * validates the wire values independently of these compile-time promises.
 */
export type EnqueueMachineCommandInput = {
  machineId: string;
  now?: number | undefined;
} & (
  | { command: MachineCommandPayload; teamSwitchChatroomId?: never }
  | { command: MarkableRoomStop; teamSwitchChatroomId: Id<'chatroom_rooms'> }
);

/** The wire-facing shape validated at runtime, wider than the typed input. */
type MarkedCommandWireInput = {
  command: MachineCommandPayload;
  teamSwitchChatroomId?: Id<'chatroom_rooms'> | undefined;
};

// fallow-ignore-next-line complexity
function assertMarkedCommandIsRoomWideStop(input: MarkedCommandWireInput): void {
  if (input.teamSwitchChatroomId === undefined) return;
  const command = input.command;
  const valid =
    command.type === 'agent.stop' &&
    command.chatroomId === input.teamSwitchChatroomId &&
    command.role === undefined &&
    command.workingDir === undefined &&
    command.workspaceId === undefined;
  if (!valid) {
    throw new Error(
      'teamSwitchChatroomId is only valid on a room-wide agent.stop for the same room'
    );
  }
}

/**
 * Insert a pending command, deriving its deadline from the command type.
 * Every deadline is capped at the max-safe stop sentinel, so a stop row stores
 * the sentinel itself and not a rounded sum above the safe-integer range.
 */
// fallow-ignore-next-line complexity
export async function enqueueMachineCommand(ctx: MutationCtx, input: EnqueueMachineCommandInput) {
  // Reject a malformed marker before any insert, including anything that would
  // otherwise be caught by the start/restart barrier below.
  assertMarkedCommandIsRoomWideStop(input);
  // Every new start/restart for a room has to cross the same durable barrier as
  // the switch itself. Checking here covers non-bulk callers too.
  if (input.command.type === 'agent.requestStart' || input.command.type === 'agent.restart') {
    await assertTeamSwitchStopComplete(ctx, input.command.chatroomId);
  }
  const now = input.now ?? Date.now();
  const deadline =
    input.teamSwitchChatroomId !== undefined
      ? TEAM_SWITCH_STOP_DEADLINE
      : Math.min(now + MACHINE_COMMAND_TTL_MS[input.command.type], MACHINE_COMMAND_STOP_DEADLINE);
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
