/**
 * Daemon-callable stop endpoints. The daemon calls `stopRole` after its own
 * role-scoped stop sequence succeeds so queued legacy commands cancel on the
 * backend. Task status stays daemon-owned: the daemon releases local tasks
 * and projects `pending`, so this mutation changes no task status.
 */

import { v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { stopRole as stopRoleUsecase } from '../../src/domain/usecase/agent/stop-role';
import { mutation } from '../_generated/server';
import { requireChatroomAccess } from '../auth/chatroomAccess';
import { requireMachineOwner } from '../auth/cli/machineAccess';

export const stopRole = mutation({
  args: {
    ...SessionIdArg,
    machineId: v.string(),
    chatroomId: v.id('chatroom_rooms'),
    role: v.string(),
  },
  handler: async (ctx, args) => {
    await requireMachineOwner(ctx, args.sessionId, args.machineId);
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    return stopRoleUsecase(ctx, {
      chatroomId: args.chatroomId,
      role: args.role,
      machineId: args.machineId,
    });
  },
});
