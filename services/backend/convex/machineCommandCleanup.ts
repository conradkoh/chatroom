import { internal } from './_generated/api';
import { internalMutation } from './_generated/server';
import { isRoomOwnerMachine } from '../src/domain/usecase/agent/room-owner-machine';
import { findTeamSwitchStop } from '../src/domain/usecase/agent/team-switch-stop';

export const recoverExpiredClaims = internalMutation({
  args: {},
  // fallow-ignore-next-line complexity
  handler: async (ctx) => {
    const now = Date.now();
    const rows = await ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_status_leaseExpiresAt', (q) =>
        q.eq('status', 'processing').lt('leaseExpiresAt', now)
      )
      .take(200);
    for (const row of rows) {
      // A stream-numbered row stays on the action stream; the claim path owns
      // only unnumbered legacy rows.
      if (row.seq !== undefined) continue;
      if (row.teamSwitchChatroomId !== undefined) {
        // A marked stop is never dropped by lease recovery. Replace the claimed
        // row with its pending form to preserve the command ID and attempt count,
        // so a delayed shutdown fact stays valid. The max-safe deadline is
        // preserved untouched.
        await ctx.db.replace('chatroom_machineCommandInbox', row._id, {
          machineId: row.machineId,
          command: row.command,
          createdAt: row.createdAt,
          deadline: row.deadline,
          attemptCount: row.attemptCount,
          status: 'pending',
          teamSwitchChatroomId: row.teamSwitchChatroomId,
        });
        continue;
      }

      // Once a room owes a switch, an expired pre-switch start/restart must not
      // be requeued: it is superseded by the marked stop. Interpret the room
      // marker only when this machine is registered to the room's owner; a stale
      // foreign reference follows ordinary expiry instead.
      if (
        (row.command.type === 'agent.requestStart' || row.command.type === 'agent.restart') &&
        (await isRoomOwnerMachine(ctx, {
          chatroomId: row.command.chatroomId,
          machineId: row.machineId,
        })) &&
        (await findTeamSwitchStop(ctx, { chatroomId: row.command.chatroomId }))
      ) {
        await ctx.db.delete('chatroom_machineCommandInbox', row._id);
        continue;
      }

      await ctx.db.delete('chatroom_machineCommandInbox', row._id);
      if (row.deadline > now)
        await ctx.db.insert('chatroom_machineCommandInbox', {
          machineId: row.machineId,
          command: row.command,
          createdAt: row.createdAt,
          deadline: row.deadline,
          attemptCount: row.attemptCount,
          status: 'pending',
        });
    }
    if (rows.length === 200)
      await ctx.scheduler.runAfter(0, internal.machineCommandCleanup.recoverExpiredClaims);
  },
});
export const cleanupExpiredMachineCommands = internalMutation({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_deadline', (q) => q.lt('deadline', Date.now()))
      .take(2000);
    for (const row of rows) {
      // Marked stops use the max-safe deadline, so this can never match one; keep
      // the guard so a corrupted sentinel can never erase the barrier.
      if (row.teamSwitchChatroomId !== undefined) continue;
      // A numbered row belongs to the action stream; deleting it would leave a
      // stream gap. The start handler checks its own deadline.
      if (row.seq !== undefined) continue;
      await ctx.db.delete('chatroom_machineCommandInbox', row._id);
    }
    if (rows.length === 2000)
      await ctx.scheduler.runAfter(0, internal.machineCommandCleanup.cleanupExpiredMachineCommands);
  },
});
