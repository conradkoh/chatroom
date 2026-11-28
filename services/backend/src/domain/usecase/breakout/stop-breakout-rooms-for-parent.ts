/**
 * Parent archive impact: stop every provisioning/running room of the parent. Rooms stay
 * readable (`isActive` stays true, lifecycle becomes `stopped`), and the parent's completed
 * status is what blocks user sends afterwards.
 */
import { revokeBreakoutSessions } from './retire-breakout-room';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { BREAKOUT_ACTIVE_CAP_PER_PARENT } from '../../entities/breakout-room';
import { requestChatroomWorkspaceAgentStop } from '../agent/request-chatroom-workspace-agent-stop';
import { enqueueMachineCommand } from '../machine/enqueue-machine-command';

export async function stopBreakoutRoomsForParent(
  ctx: MutationCtx,
  input: { parentChatroomId: Id<'chatroom_rooms'>; now: number }
): Promise<{ stopped: number }> {
  const rows = await ctx.db
    .query('chatroom_breakoutRooms')
    .withIndex('by_parent_active', (q) =>
      q.eq('parentChatroomId', input.parentChatroomId).eq('isActive', true)
    )
    .take(BREAKOUT_ACTIVE_CAP_PER_PARENT);

  let stopped = 0;
  for (const row of rows) {
    if (row.lifecycle !== 'provisioning' && row.lifecycle !== 'running') continue;
    const generation = row.runtimeGeneration + 1;
    await ctx.db.patch('chatroom_breakoutRooms', row._id, {
      lifecycle: 'stopped',
      runtimeGeneration: generation,
      provisioningStep: undefined,
      lifecycleUpdatedAt: input.now,
    });
    await revokeBreakoutSessions(ctx, row.chatroomId, input.now);
    await requestChatroomWorkspaceAgentStop(ctx, {
      chatroomId: row.chatroomId,
      finalizeChatroom: true,
    });
    await enqueueMachineCommand(ctx, {
      machineId: row.machineId,
      now: input.now,
      command: {
        type: 'daemon.breakoutStop',
        breakoutChatroomId: row.chatroomId,
        generation,
        reason: 'parent_archived',
      },
    });
    stopped += 1;
  }
  return { stopped };
}
