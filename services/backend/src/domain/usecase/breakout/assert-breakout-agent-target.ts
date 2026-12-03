/**
 * Agent-target guard for breakout rooms.
 *
 * A breakout room runs one of three container harnesses (claude-sdk, opencode-sdk, pi-sdk), in the
 * room's own container, on the room's own machine and workspace. Each needs its provider's
 * credential stored on that machine. Any other target would run an unsupported harness against a
 * workspace the room does not own, so it is refused before a config is written or a command is
 * enqueued.
 *
 * No-op for a main room and for a missing chatroom (the callers own those errors).
 */

import { ConvexError } from 'convex/values';

import { BACKEND_ERROR_CODES, type BackendError } from '../../../../config/errorCodes';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import {
  BREAKOUT_CREDENTIAL_COMMANDS,
  BREAKOUT_PROVIDER_FOR_HARNESS,
  BREAKOUT_SUPPORTED_HARNESSES,
  type BreakoutSupportedHarness,
} from '../../entities/breakout-room';

export interface AssertBreakoutAgentTargetInput {
  chatroomId: Id<'chatroom_rooms'>;
  machineId: string;
  agentHarness: string;
  /** Compared with the room's recorded workspace when both are known. */
  workingDir?: string | undefined;
}

export async function assertBreakoutAgentTarget(
  ctx: MutationCtx | QueryCtx,
  input: AssertBreakoutAgentTargetInput
): Promise<void> {
  const chatroom = await ctx.db.get('chatroom_rooms', input.chatroomId);
  if (!chatroom || chatroom.breakoutParentId === undefined) return;

  assertSupportedHarness(input.agentHarness);
  const room = await loadProvisionedRoom(ctx, input.chatroomId);
  assertSameMachine(room, input.machineId);
  assertSameWorkingDir(room, input.workingDir);
  await assertHarnessCredential(ctx, room.machineId, input.agentHarness);
}

/**
 * The room's machine must hold the credential the chosen harness needs. Presence only: the secret
 * never reaches the backend.
 */
async function assertHarnessCredential(
  ctx: MutationCtx | QueryCtx,
  machineId: string,
  agentHarness: string
): Promise<void> {
  // assertSupportedHarness has already proven membership.
  const provider = BREAKOUT_PROVIDER_FOR_HARNESS[agentHarness as BreakoutSupportedHarness];
  const capability = await ctx.db
    .query('chatroom_machineBreakoutCapabilities')
    .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
    .first();
  const configured =
    provider === 'anthropic'
      ? capability?.claudeCredential.configured === true
      : capability?.opencodeCredential?.configured === true;
  if (configured) return;
  throw new ConvexError<BackendError>({
    code: BACKEND_ERROR_CODES.BREAKOUT_HARNESS_CREDENTIAL_MISSING,
    message: `No ${provider} credential is stored on machine ${machineId}. Run \`${BREAKOUT_CREDENTIAL_COMMANDS[provider]}\` on that machine.`,
    fields: [provider],
  });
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
  ctx: MutationCtx | QueryCtx,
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
