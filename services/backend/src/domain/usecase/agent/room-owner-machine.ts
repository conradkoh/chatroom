/**
 * Room-owner machine authorization.
 *
 * A daemon may only act on a room when its authenticated machine belongs to
 * the room's owner. Stopping a previous team's processes and recording their
 * activity both use this one check so a foreign machine can never shape
 * another owner's room.
 */

import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';

type DbCtx = MutationCtx | QueryCtx;

/** True when the machine row exists and is owned by the given user. */
export async function isMachineOwnedByUser(
  ctx: DbCtx,
  args: { machineId: string; ownerId: Id<'users'> }
): Promise<boolean> {
  const machine = await ctx.db
    .query('chatroom_machines')
    .withIndex('by_machineId', (q) => q.eq('machineId', args.machineId))
    .first();
  return machine !== null && machine.userId === args.ownerId;
}

/** True when the machine is registered to the owner of the given room. */
export async function isRoomOwnerMachine(
  ctx: DbCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; machineId: string }
): Promise<boolean> {
  const room = await ctx.db.get('chatroom_rooms', args.chatroomId);
  if (!room) return false;
  return await isMachineOwnedByUser(ctx, { machineId: args.machineId, ownerId: room.ownerId });
}
