/**
 * Ephemeral start requests (`api.ephemeralStarts.*`).
 *
 * One mutation accepts a start request for the owner. A connected workspace
 * host claims it over its own session, reports the three host-only steps, and
 * writes one terminal outcome. One query returns the whole record for the UI.
 *
 * The backend never calls the host. The host pulls. Every time-based state is
 * written by `internal.sweep`, never by the host.
 */

import { ConvexError, v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { internal } from './_generated/api';
import { internalMutation, mutation, query } from './_generated/server';
import { getSession, requireSession } from './auth/session';
import { BACKEND_ERROR_CODES } from '../config/errorCodes';
import {
  ephemeralStartErrorValidator,
  ephemeralStartStepIdValidator,
  requiresFailedStep,
} from '../src/domain/entities/ephemeral-start';
import {
  completeStartRequest,
  claimNextStartRequest,
  renewStartLease,
  reportStartStep,
} from '../src/domain/usecase/ephemeral-start/host';
import { getFleetHostPresence } from '../src/domain/usecase/ephemeral-start/presence';
import {
  getEphemeralStart,
  requestEphemeralStart,
} from '../src/domain/usecase/ephemeral-start/request';
import {
  ephemeralSetupProgressValidator,
  getEphemeralSetupProgress,
} from '../src/domain/usecase/ephemeral-start/setup-progress';
import { sweepEphemeralStarts } from '../src/domain/usecase/ephemeral-start/sweep';

function validationError(
  message: string,
  fields: string[]
): ConvexError<{
  code: string;
  message: string;
  fields: string[];
}> {
  return new ConvexError({ code: BACKEND_ERROR_CODES.VALIDATION_ERROR, message, fields });
}

/** Accept one idempotent start request. Returns the request id at once. */
export const request = mutation({
  args: {
    ...SessionIdArg,
    idempotencyKey: v.string(),
  },
  handler: async (ctx, args) => {
    const auth = await requireSession(ctx, args.sessionId);
    return await requestEphemeralStart(ctx, {
      userId: auth.userId,
      idempotencyKey: args.idempotencyKey,
    });
  },
});

/** Read one request owned by the caller, including every step. */
export const get = query({
  args: {
    ...SessionIdArg,
    requestId: v.id('chatroom_ephemeralStartRequests'),
  },
  handler: async (ctx, args) => {
    const auth = await getSession(ctx, args.sessionId);
    if (auth === null) return null;
    return await getEphemeralStart(ctx, { userId: auth.userId, requestId: args.requestId });
  },
});

/**
 * The chatroom-scoped setup progress read for the chatroom header.
 * Null for an unauthenticated caller, another owner, a main chatroom, or a
 * chatroom with no setup row.
 */
export const getForChatroom = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
  },
  returns: v.union(v.null(), ephemeralSetupProgressValidator),
  handler: async (ctx, args) => {
    const auth = await getSession(ctx, args.sessionId);
    if (auth === null) return null;
    return await getEphemeralSetupProgress(ctx, {
      userId: auth.userId,
      chatroomId: args.chatroomId,
    });
  },
});

/**
 * Whether the caller has a workspace host inside the presence window.
 * The create-ephemeral gate reads this; it is owner-scoped.
 */
export const hasConnectedHost = query({
  args: {
    ...SessionIdArg,
  },
  handler: async (ctx, args) => {
    const auth = await getSession(ctx, args.sessionId);
    if (auth === null) return { connected: false, hostCount: 0 };
    return await getFleetHostPresence(ctx, { userId: auth.userId, now: Date.now() });
  },
});

/** Claim the owner's oldest unexpired queued request. One host wins. */
export const claimNext = mutation({
  args: {
    ...SessionIdArg,
    hostId: v.string(),
    hostName: v.string(),
    /**
     * The registered machine the host runs beside. `null` clears a stale value
     * because the host has no machine; absent leaves the stored value alone.
     */
    servedMachineId: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    const auth = await requireSession(ctx, args.sessionId);
    return await claimNextStartRequest(ctx, {
      userId: auth.userId,
      hostId: args.hostId,
      hostName: args.hostName,
      sessionId: args.sessionId,
      ...(args.servedMachineId === undefined ? {} : { servedMachineId: args.servedMachineId }),
    });
  },
});

/** Extend the lease of one claim. The run deadline never moves. */
export const renew = mutation({
  args: {
    ...SessionIdArg,
    requestId: v.id('chatroom_ephemeralStartRequests'),
  },
  handler: async (ctx, args) => {
    const auth = await requireSession(ctx, args.sessionId);
    return await renewStartLease(ctx, {
      userId: auth.userId,
      requestId: args.requestId,
      sessionId: args.sessionId,
    });
  },
});

/** Record one forward step transition from the claim holder. */
export const reportStep = mutation({
  args: {
    ...SessionIdArg,
    requestId: v.id('chatroom_ephemeralStartRequests'),
    step: ephemeralStartStepIdValidator,
    state: v.union(v.literal('running'), v.literal('succeeded'), v.literal('skipped')),
  },
  handler: async (ctx, args) => {
    const auth = await requireSession(ctx, args.sessionId);
    return await reportStartStep(ctx, {
      userId: auth.userId,
      requestId: args.requestId,
      sessionId: args.sessionId,
      step: args.step,
      state: args.state,
    });
  },
});

/** Write the terminal outcome from the claim holder. */
export const complete = mutation({
  args: {
    ...SessionIdArg,
    requestId: v.id('chatroom_ephemeralStartRequests'),
    status: v.union(v.literal('ready'), v.literal('failed')),
    errorCategory: v.optional(ephemeralStartErrorValidator),
    failedStep: v.optional(ephemeralStartStepIdValidator),
  },
  // fallow-ignore-next-line complexity
  handler: async (ctx, args) => {
    const auth = await requireSession(ctx, args.sessionId);

    if (args.status === 'ready') {
      const result = await completeStartRequest(ctx, {
        userId: auth.userId,
        requestId: args.requestId,
        sessionId: args.sessionId,
        outcome: { status: 'ready' },
      });
      // The dispatch no-ops when no run is pending, so a plain ready start pays
      // only one scheduled call. Schedule in the ready write's transaction.
      if (result.ignored !== true && result.chatroomId !== undefined) {
        await ctx.scheduler.runAfter(0, internal.ephemeralRuns.dispatch, {
          chatroomId: result.chatroomId,
        });
      }
      return result;
    }

    if (args.errorCategory === undefined) {
      throw validationError('A failed request needs an error category', ['errorCategory']);
    }
    if (requiresFailedStep(args.errorCategory) && args.failedStep === undefined) {
      throw validationError('A failed request needs a failed step', ['failedStep']);
    }
    return await completeStartRequest(ctx, {
      userId: auth.userId,
      requestId: args.requestId,
      sessionId: args.sessionId,
      outcome: {
        status: 'failed',
        errorCategory: args.errorCategory,
        ...(args.failedStep === undefined ? {} : { failedStep: args.failedStep }),
      },
    });
  },
});

/**
 * Advance every time-based transition. A bounded batch that did work
 * reschedules one immediate pass, so a large backlog drains without one
 * mutation exceeding its budget.
 */
export const sweep = internalMutation({
  args: {},
  handler: async (ctx) => {
    const result = await sweepEphemeralStarts(ctx, Date.now());
    if (result.didWork) {
      await ctx.scheduler.runAfter(0, internal.ephemeralStarts.sweep, {});
    }
    return result;
  },
});
