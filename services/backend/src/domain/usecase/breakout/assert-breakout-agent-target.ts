/**
 * Agent-target guard for breakout rooms.
 *
 * PR 1 runs only Claude-SDK harnesses, in the room's own container, on the room's own machine and
 * workspace. Any other target would run an unsupported harness against a workspace the room does
 * not own, so it is refused before a config is written or a command is enqueued.
 *
 * No-op for a main room and for a missing chatroom (the callers own those errors).
 */

import { ConvexError } from 'convex/values';

import { BACKEND_ERROR_CODES, type BackendError } from '../../../../config/errorCodes';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { BREAKOUT_SUPPORTED_HARNESSES } from '../../entities/breakout-room';

export interface AssertBreakoutAgentTargetInput {
  chatroomId: Id<'chatroom_rooms'>;
  machineId: string;
  agentHarness: string;
  /** Compared with the room's recorded workspace when both are known. */
  workingDir?: string | undefined;
}

export async function assertBreakoutAgentTarget(
  ctx: MutationCtx,
  input: AssertBreakoutAgentTargetInput
): Promise<void> {
  const chatroom = await ctx.db.get('chatroom_rooms', input.chatroomId);
  if (!chatroom || chatroom.breakoutParentId === undefined) return;

  assertSupportedHarness(input.agentHarness);
  const room = await loadProvisionedRoom(ctx, input.chatroomId);
  assertSameMachine(room, input.machineId);
  assertSameWorkingDir(room, input.workingDir);
}

function assertSupportedHarness(agentHarness: string): void {
  if ((BREAKOUT_SUPPORTED_HARNESSES as readonly string[]).includes(agentHarness)) return;
  throw new ConvexError<BackendError>({
    code: BACKEND_ERROR_CODES.BREAKOUT_HARNESS_UNSUPPORTED,
    message: `Breakout rooms support only the ${BREAKOUT_SUPPORTED_HARNESSES.join(', ')} harness.`,
  });
}

/**
 * Loads the room's lifecycle row. Fail closed: a breakout room without a lifecycle row is not
 * provisioned, and P4/P6 always have one, so it is treated like a retired room.
 */
async function loadProvisionedRoom(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<Doc<'chatroom_breakoutRooms'>> {
  const room = await ctx.db
    .query('chatroom_breakoutRooms')
    .withIndex('by_chatroomId', (q) => q.eq('chatroomId', chatroomId))
    .first();
  if (room && room.lifecycle !== 'retired' && room.isActive !== false) return room;
  throw new ConvexError<BackendError>({
    code: BACKEND_ERROR_CODES.BREAKOUT_ROOM_RETIRED,
    message: 'This breakout room is retired or no longer provisioned.',
  });
}

function assertSameMachine(room: Doc<'chatroom_breakoutRooms'>, machineId: string): void {
  if (room.machineId === machineId) return;
  throw new ConvexError<BackendError>({
    code: BACKEND_ERROR_CODES.BREAKOUT_MACHINE_MISMATCH,
    message: `Breakout room agents run only on machine ${room.machineId}.`,
  });
}

/** Compared only when both the request and the room know the working directory. */
function assertSameWorkingDir(room: Doc<'chatroom_breakoutRooms'>, workingDir?: string): void {
  if (workingDir === undefined || room.workingDir === undefined) return;
  if (room.workingDir === workingDir) return;
  throw new ConvexError<BackendError>({
    code: BACKEND_ERROR_CODES.BREAKOUT_MACHINE_MISMATCH,
    message: `Breakout room agents run only in ${room.workingDir}.`,
  });
}
