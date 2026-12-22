/**
 * Apply to machine public API and internal workers.
 *
 * Thin handlers over `services/backend/src/domain/usecase/agent/apply-to-machine-run.ts`.
 * `start` authenticates the session and requires ownership of the source chatroom.
 * `cancel` and `dismiss` require a session and scope by run owner. `getCurrentRun`
 * and `listTargets` fail open so a sidebar never paints an error line for a
 * foreign, absent, or unauthenticated read.
 */

import { paginationOptsValidator } from 'convex/server';
import { v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { internal } from './_generated/api';
import { internalMutation, mutation, query } from './_generated/server';
import { requireChatroomAccess } from './auth/chatroomAccess';
import { getSession, requireSession } from './auth/session';
import {
  cancelApplyToMachineRun,
  discoverApplyToMachineStep,
  dismissApplyToMachineRun,
  getCurrentApplyToMachineRun,
  listApplyToMachineTargets,
  runApplyToMachineLaneStep,
  settleApplyToMachineRun,
  startApplyToMachine,
  sweepApplyToMachineRuns,
} from '../src/domain/usecase/agent/apply-to-machine-run';

export const start = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    workspaceId: v.id('chatroom_workspaces'),
  },
  handler: async (ctx, args) => {
    const { session } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    return startApplyToMachine(ctx, {
      chatroomId: args.chatroomId,
      workspaceId: args.workspaceId,
      requestedBy: session.userId,
    });
  },
});

export const cancel = mutation({
  args: {
    ...SessionIdArg,
    runId: v.id('chatroom_applyToMachineRuns'),
  },
  handler: async (ctx, args) => {
    const session = await requireSession(ctx, args.sessionId);
    return cancelApplyToMachineRun(ctx, { runId: args.runId, userId: session.userId });
  },
});

export const dismiss = mutation({
  args: {
    ...SessionIdArg,
    runId: v.id('chatroom_applyToMachineRuns'),
  },
  handler: async (ctx, args) => {
    const session = await requireSession(ctx, args.sessionId);
    return dismissApplyToMachineRun(ctx, { runId: args.runId, userId: session.userId });
  },
});

export const getCurrentRun = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
  },
  handler: async (ctx, args) => {
    const session = await getSession(ctx, args.sessionId);
    if (session === null) return null;
    return getCurrentApplyToMachineRun(ctx, {
      userId: session.userId,
      chatroomId: args.chatroomId,
    });
  },
});

export const listTargets = query({
  args: {
    ...SessionIdArg,
    runId: v.id('chatroom_applyToMachineRuns'),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    const session = await getSession(ctx, args.sessionId);
    if (session === null) return { page: [], isDone: true, continueCursor: '' };
    return listApplyToMachineTargets(ctx, {
      userId: session.userId,
      runId: args.runId,
      paginationOpts: args.paginationOpts,
    });
  },
});

/** Scheduled worker: one discovery page per call. */
export const discoverStep = internalMutation({
  args: { runId: v.id('chatroom_applyToMachineRuns') },
  handler: (ctx, args) => discoverApplyToMachineStep(ctx, args),
});

/** Scheduled worker: one lane job per call, fenced by the lane chain token. */
export const runLaneStep = internalMutation({
  args: {
    runId: v.id('chatroom_applyToMachineRuns'),
    slot: v.number(),
    token: v.number(),
  },
  handler: (ctx, args) => runApplyToMachineLaneStep(ctx, args),
});

/** Scheduled worker: completion barrier for all lanes of a run. */
export const settleRun = internalMutation({
  args: { runId: v.id('chatroom_applyToMachineRuns') },
  handler: (ctx, args) => settleApplyToMachineRun(ctx, args),
});

/** Cron worker: restart dead chains, fail stuck work, delete expired runs, jobs, and lanes. */
export const sweep = internalMutation({
  args: {},
  handler: async (ctx) => {
    const result = await sweepApplyToMachineRuns(ctx, Date.now());
    if (result.hasMore) {
      await ctx.scheduler.runAfter(0, internal.applyToMachine.sweep, {});
    }
    return result;
  },
});
