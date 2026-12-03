/**
 * Team-switch stop barrier.
 *
 * A team switch records one durable, room-wide marked `agent.stop` per
 * registered owner machine. While any marked row is outstanding, starts,
 * restarts, start authorization and task claims for the room are refused.
 * Physical completion happens only on an authenticated shutdown fact that
 * names a previously claimed marked command for the same room and machine.
 *
 * This module centralises the barrier reads, the stale-observation gate and
 * the ordered acknowledgement so the switch, the daemon and the start writers
 * all agree on one definition.
 */

import { ConvexError } from 'convex/values';

import { reconcileAgentStatusAfterStop } from './reconcile-agent-status-after-stop';
import { findTeamSwitchStop, shouldDropTeamSwitchObservation } from './team-switch-observation';
import { BACKEND_ERROR_CODES, type BackendError } from '../../../../config/errorCodes';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { getActiveTeamStructure } from '../team/active-team-structure';

export { findTeamSwitchStop, shouldDropTeamSwitchObservation };

type DbCtx = MutationCtx | QueryCtx;

/** Throws a recoverable `TEAM_SWITCH_IN_PROGRESS` while the room owes a stop. */
export async function assertTeamSwitchStopComplete(
  ctx: DbCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<void> {
  const outstanding = await findTeamSwitchStop(ctx, { chatroomId });
  if (!outstanding) return;
  throw new ConvexError<BackendError>({
    code: BACKEND_ERROR_CODES.TEAM_SWITCH_IN_PROGRESS,
    message: 'A team switch is waiting for the previous agents to stop. Try again shortly.',
  });
}

/**
 * Ordered completion of an authenticated marked stop. Only a fact that names a
 * previously claimed marked command for the same room and machine may call
 * this. It removes leftover same-room launch rows on that machine, reconciles
 * the machine's retained active-member rows, records the machine's watermark
 * without touching the assignment token, and deletes the marked row.
 */
// fallow-ignore-next-line complexity
export async function finishTeamSwitchStop(
  ctx: MutationCtx,
  args: {
    command: Doc<'chatroom_machineCommandInbox'>;
    machineId: string;
    emittedAt: number;
    revisionKey: string;
  }
): Promise<{ reconciledRoleCount: number }> {
  const roomId = args.command.teamSwitchChatroomId;
  if (
    roomId === undefined ||
    args.command.machineId !== args.machineId ||
    args.command.command.type !== 'agent.stop' ||
    args.command.command.chatroomId !== roomId
  ) {
    throw new Error('finishTeamSwitchStop received a command that is not a marked room stop');
  }

  // Clear older same-room launches queued on this machine before releasing the
  // barrier. Pending rows are normally removed at switch time; a processing row
  // that was claimed before the switch has already drained ahead of the stop.
  const statuses = ['pending', 'processing'] as const;
  for (const status of statuses) {
    const rows = await ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_machine_status_deadline', (q) =>
        q.eq('machineId', args.machineId).eq('status', status)
      )
      .take(513);
    for (const row of rows) {
      if (row._id === args.command._id) continue;
      if (row.command.type !== 'agent.requestStart' && row.command.type !== 'agent.restart')
        continue;
      if (row.command.chatroomId !== roomId) continue;
      await ctx.db.delete('chatroom_machineCommandInbox', row._id);
    }
  }

  const reconciled = await reconcileAgentStatusAfterStop(ctx, {
    machineId: args.machineId,
    scope: { chatroomId: roomId },
    emittedAt: args.emittedAt,
    revisionKey: args.revisionKey,
    switchCompletion: true,
  });

  const active = await getActiveTeamStructure(ctx, roomId);
  if (active) {
    const watermarks = (active.teamStopWatermarks ?? []).filter(
      (mark) => mark.machineId !== args.machineId
    );
    watermarks.push({ machineId: args.machineId, emittedAt: args.emittedAt });
    // The token (`updatedAt`) is deliberately untouched: acknowledging a stop
    // is not a new assignment for already-displayed confirmation dialogs.
    await ctx.db.patch('chatroom_activeTeamStructures', active._id, {
      teamStopWatermarks: watermarks,
    });
  }

  await ctx.db.delete('chatroom_machineCommandInbox', args.command._id);
  return { reconciledRoleCount: reconciled.reconciledCount };
}
