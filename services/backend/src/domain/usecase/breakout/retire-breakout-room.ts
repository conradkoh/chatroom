/**
 * Retire a breakout room: the terminal lifecycle exit. Used by the user retire mutation and
 * by machine deletion. Keeps every row the room owns (messages, workspace, attention) so the
 * room stays readable; only `isActive`/`lifecycle` and the session credentials change.
 */
import { ConvexError } from 'convex/values';

import { BACKEND_ERROR_CODES, type BackendError } from '../../../../config/errorCodes';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import type { BreakoutLifecycle } from '../../entities/breakout-room';
import { requestChatroomWorkspaceAgentStop } from '../agent/request-chatroom-workspace-agent-stop';
import { disableScheduledPromptsForArchive } from '../chatroom/lifecycle-impacts';
import { enqueueMachineCommand } from '../machine/enqueue-machine-command';
import type { PurgeKey } from '../machine/machine-scoped-tables';

export interface RetireBreakoutRoomInput {
  chatroomId: Id<'chatroom_rooms'>;
  reason: 'user' | 'machine_deleted';
  now: number;
  /** False for machine deletion: the machine row is already gone, so no stop command is useful. */
  enqueueStop: boolean;
}

export type RetireBreakoutRoomStatus = 'retired' | 'already_retired';

/** PR 2 seam: claims/releases arrive with one-click backlog deploy. No-op in PR 1. */
function releaseBreakoutClaims(_ctx: MutationCtx, _chatroomId: Id<'chatroom_rooms'>): void {}

/**
 * Revoke every un-revoked room-scoped session for a room. Idempotent: an already revoked
 * session is left untouched, so its `revokedAt` keeps the first revocation time.
 */
export async function revokeBreakoutSessions(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  now: number
): Promise<number> {
  const sessions = await ctx.db
    .query('chatroom_breakoutSessions')
    .withIndex('by_chatroomId', (q) => q.eq('chatroomId', chatroomId))
    .collect();
  let revoked = 0;
  for (const session of sessions) {
    if (session.revokedAt !== undefined) continue;
    await ctx.db.patch('chatroom_breakoutSessions', session._id, { revokedAt: now });
    revoked += 1;
  }
  return revoked;
}

/** Retired rooms never count toward the review indicator. */
async function deactivateAttention(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  now: number
): Promise<void> {
  const attention = await ctx.db
    .query('chatroom_breakoutAttention')
    .withIndex('by_chatroomId', (q) => q.eq('chatroomId', chatroomId))
    .first();
  if (!attention) return;
  await ctx.db.patch('chatroom_breakoutAttention', attention._id, { isActive: false, seenAt: now });
}

// fallow-ignore-next-line complexity
export async function retireBreakoutRoom(
  ctx: MutationCtx,
  input: RetireBreakoutRoomInput
): Promise<{ status: RetireBreakoutRoomStatus }> {
  const row = await ctx.db
    .query('chatroom_breakoutRooms')
    .withIndex('by_chatroomId', (q) => q.eq('chatroomId', input.chatroomId))
    .first();
  if (!row) {
    throw new ConvexError<BackendError>({
      code: BACKEND_ERROR_CODES.BREAKOUT_ROOM_NOT_FOUND,
      message: 'Breakout room not found.',
    });
  }
  // Retire is terminal and idempotent: a second call writes nothing and enqueues nothing.
  if (row.lifecycle === 'retired' || row.isActive === false) {
    return { status: 'already_retired' };
  }

  const generation = row.runtimeGeneration + 1;
  await ctx.db.patch('chatroom_breakoutRooms', row._id, {
    lifecycle: 'retired',
    isActive: false,
    retiredAt: input.now,
    retiredReason: input.reason,
    runtimeGeneration: generation,
    provisioningStep: undefined,
    lifecycleUpdatedAt: input.now,
  });
  // The room is read-only from here on; its history stays in place.
  await ctx.db.patch('chatroom_rooms', input.chatroomId, { status: 'completed' });

  await deactivateAttention(ctx, input.chatroomId, input.now);

  await revokeBreakoutSessions(ctx, input.chatroomId, input.now);
  await disableScheduledPromptsForArchive(ctx, input.chatroomId, input.now);
  await requestChatroomWorkspaceAgentStop(ctx, {
    chatroomId: input.chatroomId,
    finalizeChatroom: true,
  });
  releaseBreakoutClaims(ctx, input.chatroomId);

  if (input.enqueueStop) {
    await enqueueMachineCommand(ctx, {
      machineId: row.machineId,
      now: input.now,
      command: {
        type: 'daemon.breakoutStop',
        breakoutChatroomId: input.chatroomId,
        generation,
        reason: 'retire',
      },
    });
  }
  return { status: 'retired' };
}

/** Budget charged per retired room (breakout row + room + attention + sessions + stop command). */
const RETIRE_ROOM_COST = 3;

/** Lifecycles a machine deletion retires: every non-retired state. */
const MACHINE_RETIRABLE_LIFECYCLES: readonly BreakoutLifecycle[] = [
  'provisioning',
  'running',
  'stopped',
  'failed',
];

/**
 * Retire every non-retired room on a machine, in budgeted slices, for the machine purge.
 * Retiring moves a room out of its lifecycle index, so re-reading the same index in a later
 * batch never returns a room twice.
 */
// fallow-ignore-next-line complexity
export async function retireBreakoutRoomsForMachine(
  ctx: MutationCtx,
  key: PurgeKey,
  budget: number
): Promise<{ cost: number; drained: boolean }> {
  if (budget < RETIRE_ROOM_COST) return { cost: 0, drained: false };

  const now = Date.now();
  let cost = 0;
  let drained = true;
  for (const lifecycle of MACHINE_RETIRABLE_LIFECYCLES) {
    const limit = Math.floor((budget - cost) / RETIRE_ROOM_COST);
    // No budget left for even one room: this lifecycle is unfinished, so the batch is not drained.
    if (limit <= 0) {
      drained = false;
      continue;
    }
    const rows = await ctx.db
      .query('chatroom_breakoutRooms')
      .withIndex('by_machine_lifecycle', (q) =>
        q.eq('machineId', key.machineId).eq('lifecycle', lifecycle)
      )
      .take(limit);
    for (const row of rows) {
      await retireBreakoutRoom(ctx, {
        chatroomId: row.chatroomId,
        reason: 'machine_deleted',
        now,
        enqueueStop: false,
      });
      cost += RETIRE_ROOM_COST;
    }
    if (rows.length >= limit) drained = false;
  }
  return { cost, drained };
}
