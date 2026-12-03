/**
 * Room-owner machine authorization.
 *
 * A daemon may only act on a room when its authenticated machine belongs to
 * the room's owner. Starting agents, recording lifecycle observations, planning
 * stops and writing task state all use this one check so a foreign machine can
 * never shape another owner's room.
 *
 * Target identity (a launch snapshot, participant, projected machine id or
 * command payload) describes *what* an operation addresses. It never grants
 * authorization.
 */

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';

type DbCtx = MutationCtx | QueryCtx;

/** Verified room + machine documents for one authenticated owner. */
export type RoomOwnerMachineScope = {
  actorUserId: Id<'users'>;
  room: Doc<'chatroom_rooms'>;
  machine: Doc<'chatroom_machines'>;
};

async function findMachineById(ctx: DbCtx, machineId: string) {
  return await ctx.db
    .query('chatroom_machines')
    .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
    .first();
}

/**
 * Resolve the room/machine pair only when the authenticated actor owns both.
 *
 * Callers may pass documents already read in the same transaction; they must
 * match the requested ids and carry the actual owner fields. Ownership changes
 * therefore invalidate an earlier read before a conflicting write commits,
 * because Convex serializes the transaction.
 */
// fallow-ignore-next-line complexity
export async function authorizeRoomOwnerMachine(
  ctx: DbCtx,
  args: {
    actorUserId: Id<'users'>;
    machineId: string;
    chatroomId: Id<'chatroom_rooms'>;
    loadedRoom?: Doc<'chatroom_rooms'> | null | undefined;
    loadedMachine?: Doc<'chatroom_machines'> | null | undefined;
  }
): Promise<RoomOwnerMachineScope | null> {
  const room =
    args.loadedRoom === undefined
      ? await ctx.db.get('chatroom_rooms', args.chatroomId)
      : args.loadedRoom;
  if (!room || room._id !== args.chatroomId) return null;

  const machine =
    args.loadedMachine === undefined
      ? await findMachineById(ctx, args.machineId)
      : args.loadedMachine;
  if (!machine || machine.machineId !== args.machineId) return null;

  if (args.actorUserId !== room.ownerId || room.ownerId !== machine.userId) return null;

  return { actorUserId: args.actorUserId, room, machine };
}

/** True when the machine row exists and is owned by the given user. */
export async function isMachineOwnedByUser(
  ctx: DbCtx,
  args: { machineId: string; ownerId: Id<'users'> }
): Promise<boolean> {
  const machine = await findMachineById(ctx, args.machineId);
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
