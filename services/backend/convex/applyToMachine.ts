/**
 * Apply to machine public API.
 *
 * Two thin handlers over `services/backend/src/domain/usecase/agent/apply-to-machine.ts`.
 * Every handler authenticates the session and requires ownership of the source chatroom.
 */

import { v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { mutation, query } from './_generated/server';
import { requireChatroomAccess } from './auth/chatroomAccess';
import {
  applyToMachine as applyToMachineUseCase,
  getApplyToMachinePlan as getApplyToMachinePlanUseCase,
} from '../src/domain/usecase/agent/apply-to-machine';

// fallow-ignore-next-line code-duplication
export const getApplyToMachinePlan = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    workspaceId: v.id('chatroom_workspaces'),
  },
  handler: async (ctx, args) => {
    const { session } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    return getApplyToMachinePlanUseCase(ctx, {
      chatroomId: args.chatroomId,
      workspaceId: args.workspaceId,
      requestedBy: session.userId,
    });
  },
});

export const applyToMachine = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    workspaceId: v.id('chatroom_workspaces'),
    token: v.string(),
  },
  handler: async (ctx, args) => {
    const { session } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    return applyToMachineUseCase(ctx, {
      chatroomId: args.chatroomId,
      workspaceId: args.workspaceId,
      token: args.token,
      requestedBy: session.userId,
    });
  },
});
