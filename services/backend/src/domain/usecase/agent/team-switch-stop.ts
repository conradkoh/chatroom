/**
 * Team-switch stop barrier.
 *
 * A team switch records one durable, room-wide marked `agent.stop` per
 * registered owner machine. While any marked row is outstanding, starts,
 * restarts, start authorization and task claims for the room are refused.
 * Physical completion happens only on an authenticated shutdown fact that
 * names a previously claimed marked command holding a verified-target proof and
 * a durable causal position.
 *
 * This module centralises the barrier reads, the causal observation gate and
 * the ordered acknowledgement so the switch, the daemon and the start writers
 * all agree on one definition.
 */

import { ConvexError } from 'convex/values';

import {
  readStatusRowsForTargets,
  reconcileVerifiedTeamSwitchStopRows,
  type StopTarget,
} from './reconcile-agent-status-after-stop';
import type { RoomOwnerMachineScope } from './room-owner-machine';
import {
  compareOutboxOrder,
  findTeamSwitchStop,
  isValidOutboxOrder,
  shouldDropTeamSwitchObservation,
  type LifecycleOutboxOrder,
} from './team-switch-observation';
import { BACKEND_ERROR_CODES, type BackendError } from '../../../../config/errorCodes';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { getActiveTeamStructure } from '../team/active-team-structure';

export { findTeamSwitchStop, isValidOutboxOrder, shouldDropTeamSwitchObservation };
export type { LifecycleOutboxOrder };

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
 * Ordered completion of an authenticated marked stop.
 *
 * The verified-owner scope and command were resolved by the lifecycle
 * dispatcher. This resets every status row in the reported target scope by
 * document id, advances the machine's wall floor and causal position, then
 * deletes the marker — all in the caller's mutation transaction. The fact
 * names its exact stopped targets, so no room scan runs. Errors propagate so
 * the durable delivery retries; there is no catch-and-delete path.
 *
 * Returns `{ skipped: true }` when the presented position is not causally newer
 * than an already-recorded same-journal floor. A verified stop from a different
 * journal may replace the journal while preserving the numeric wall maximum.
 */
// fallow-ignore-next-line complexity
export async function finishTeamSwitchStop(
  ctx: MutationCtx,
  args: {
    scope: RoomOwnerMachineScope;
    command: Doc<'chatroom_machineCommandInbox'>;
    emittedAt: number;
    outboxOrder: LifecycleOutboxOrder;
    /** Exact scope the daemon stopped. */
    stoppedTargets: readonly StopTarget[];
  }
): Promise<{ skipped?: boolean | undefined; reconciledRoleCount?: number | undefined }> {
  const roomId = args.command.teamSwitchChatroomId;
  if (
    roomId === undefined ||
    args.command.machineId !== args.scope.machine.machineId ||
    args.command.command.type !== 'agent.stop' ||
    args.command.command.chatroomId !== roomId ||
    args.scope.room._id !== roomId
  ) {
    throw new Error('finishTeamSwitchStop received a command that is not a marked room stop');
  }

  const active = await getActiveTeamStructure(ctx, roomId);
  const previousFloor = active?.teamStopWatermarks?.find(
    (mark) => mark.machineId === args.scope.machine.machineId
  );
  if (previousFloor?.outboxOrder) {
    // An older replay of the same journal must not release the marker or move
    // the floor backwards. A different journal is a new verified generation and
    // may replace the journal position (wall maximum is preserved below).
    if (compareOutboxOrder(args.outboxOrder, previousFloor.outboxOrder) === 'stale')
      return { skipped: true };
  }

  // The fact names the exact scope the daemon changed, so Convex reads only
  // those target rows and never scans the room.
  const rows = await readStatusRowsForTargets(ctx, {
    chatroomId: roomId,
    machineId: args.scope.machine.machineId,
    targets: args.stoppedTargets,
  });

  const reconciled = await reconcileVerifiedTeamSwitchStopRows(ctx, {
    scope: { chatroomId: roomId },
    rows,
    emittedAt: args.emittedAt,
    outboxOrder: args.outboxOrder,
  });

  if (active) {
    const watermarks = (active.teamStopWatermarks ?? []).filter(
      (mark) => mark.machineId !== args.scope.machine.machineId
    );
    watermarks.push({
      machineId: args.scope.machine.machineId,
      // Nondecreasing wall maximum: previous floor, shutdown emission and the
      // largest retained row timestamp. Kept for legacy ordering/diagnostics;
      // the outbox order above is the causal authority.
      emittedAt: Math.max(
        previousFloor?.emittedAt ?? 0,
        args.emittedAt,
        reconciled.greatestObservedAt
      ),
      outboxOrder: args.outboxOrder,
    });
    // The token (`updatedAt`) is deliberately untouched: acknowledging a stop
    // is not a new assignment for already-displayed confirmation dialogs.
    await ctx.db.patch('chatroom_activeTeamStructures', active._id, {
      teamStopWatermarks: watermarks,
    });
  }

  await ctx.db.delete('chatroom_machineCommandInbox', args.command._id);
  return { reconciledRoleCount: reconciled.reconciledRoleCount };
}
