/**
 * Read-only team-switch barrier and low-water-mark gates.
 *
 * Kept separate from `team-switch-stop.ts` so the projection read model can use
 * it without importing the completion/reconciliation path (which imports the
 * read model).
 */

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { getActiveTeamStructure } from '../team/active-team-structure';

type DbCtx = MutationCtx | QueryCtx;

export async function findTeamSwitchStop(
  ctx: DbCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; machineId?: string | undefined }
): Promise<Doc<'chatroom_machineCommandInbox'> | null> {
  const machineId = args.machineId;
  if (machineId !== undefined) {
    return (
      (await ctx.db
        .query('chatroom_machineCommandInbox')
        .withIndex('by_team_switch_chatroom_machine', (q) =>
          q.eq('teamSwitchChatroomId', args.chatroomId).eq('machineId', machineId)
        )
        .first()) ?? null
    );
  }
  return (
    (await ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_team_switch_chatroom_machine', (q) =>
        q.eq('teamSwitchChatroomId', args.chatroomId)
      )
      .first()) ?? null
  );
}

/**
 * True when a daemon observation must be discarded: a marked stop is
 * outstanding for that machine, or the observation was emitted at or before
 * the machine's room-local low-water mark.
 */
export async function shouldDropTeamSwitchObservation(
  ctx: DbCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    machineId: string;
    emittedAt?: number | undefined;
  }
): Promise<boolean> {
  const barrier = await findTeamSwitchStop(ctx, {
    chatroomId: args.chatroomId,
    machineId: args.machineId,
  });
  if (barrier) return true;
  if (args.emittedAt === undefined) return false;
  const active = await getActiveTeamStructure(ctx, args.chatroomId);
  const floor = active?.teamStopWatermarks?.find((mark) => mark.machineId === args.machineId);
  return floor !== undefined && args.emittedAt <= floor.emittedAt;
}
