/**
 * Ephemeral start request — every time-based transition and cleanup.
 *
 * Only this module writes a time cause. A queue-deadline expiry reports
 * `no-host`; a run-deadline expiry reports `setup-timeout` and never requeues;
 * a lease expiry at the third claim reports `host-lost`.
 *
 * Each category takes one bounded batch and reports whether it did work, so the
 * Convex mutation can schedule another pass when a batch filled up.
 */

import { internal } from '../../../../convex/_generated/api';
import type { Doc } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import {
  EPHEMERAL_DELETE_DEADLINE_MS,
  EPHEMERAL_DELETE_HOST_LOST,
  EPHEMERAL_DELETE_HOST_OFFLINE,
  EPHEMERAL_DELETE_MAX_ATTEMPTS,
} from '../../entities/chatroom';
import {
  EPHEMERAL_RUN_DISPATCH_GRACE_MS,
  EPHEMERAL_RUN_PENDING_TTL_MS,
  EPHEMERAL_RUN_SWEEP_BATCH,
} from '../../entities/ephemeral-run';
import {
  EPHEMERAL_START_ERROR_MESSAGES,
  EPHEMERAL_START_MAX_ATTEMPTS,
  EPHEMERAL_START_QUEUE_DEADLINE_MS,
  EPHEMERAL_START_RETENTION_MS,
  EPHEMERAL_START_STEPS,
  EPHEMERAL_START_SWEEP_BATCH,
  FLEET_HOST_RETENTION_MS,
  initialSteps,
} from '../../entities/ephemeral-start';
import type { EphemeralStartStep, EphemeralStartStepId } from '../../entities/ephemeral-start';
import { resolveEphemeralPhase } from '../chatroom/resolve-ephemeral-phase';

type StartRequestRow = Doc<'chatroom_ephemeralStartRequests'>;

function isActiveStep(step: string | undefined): step is EphemeralStartStepId {
  return step !== undefined && (EPHEMERAL_START_STEPS as readonly string[]).includes(step);
}

/** The active step the request is working on, or the last active step fallback. */
function activeStepOf(row: StartRequestRow): EphemeralStartStepId {
  if (isActiveStep(row.currentStep)) return row.currentStep;
  const running = row.steps.find((step) => step.state === 'running' && isActiveStep(step.id));
  if (running !== undefined && isActiveStep(running.id)) return running.id;
  return 'register-workspace';
}

/** Mark one step failed and leave the earlier steps untouched. */
function stepsWithFailure(
  steps: readonly EphemeralStartStep[],
  failedStep: EphemeralStartStepId,
  now: number
): EphemeralStartStep[] {
  return steps.map((step) =>
    step.id === failedStep
      ? { id: step.id, state: 'failed', startedAt: step.startedAt ?? now, finishedAt: now }
      : step
  );
}

/** Mark the claim step failed and every later step skipped. */
function stepsWithNoHost(now: number): EphemeralStartStep[] {
  return initialSteps().map((step, index) => {
    if (index === 0) {
      return { id: step.id, state: 'failed', startedAt: now, finishedAt: now };
    }
    return { id: step.id, state: 'skipped', finishedAt: now };
  });
}

/** Terminal patch shared by every swept failure. */
function terminalPatch(
  steps: EphemeralStartStep[],
  failedStep: EphemeralStartStepId,
  category: 'no-host' | 'host-lost' | 'setup-timeout',
  now: number
) {
  return {
    status:
      category === 'no-host' || category === 'setup-timeout'
        ? ('timed_out' as const)
        : ('failed' as const),
    steps,
    currentStep: undefined,
    failedStep,
    errorCategory: category,
    errorMessage: EPHEMERAL_START_ERROR_MESSAGES[category],
    completedAt: now,
    expiresAt: now + EPHEMERAL_START_RETENTION_MS,
    updatedAt: now,
  };
}

/** Requeue one lost claim. The attempt count is kept; the step table restarts. */
function requeuePatch(now: number) {
  return {
    status: 'queued' as const,
    hostId: undefined,
    hostName: undefined,
    claimedBySessionId: undefined,
    leaseExpiresAt: undefined,
    runDeadline: undefined,
    currentStep: undefined,
    steps: initialSteps(),
    queueDeadline: now + EPHEMERAL_START_QUEUE_DEADLINE_MS,
    updatedAt: now,
  };
}

/** Expire queued requests, requeue or fail lost claims, and time out slow runs. */
async function expireQueued(ctx: MutationCtx, now: number): Promise<boolean> {
  const rows = await ctx.db
    .query('chatroom_ephemeralStartRequests')
    .withIndex('by_status_queueDeadline', (q) => q.eq('status', 'queued').lte('queueDeadline', now))
    .take(EPHEMERAL_START_SWEEP_BATCH);

  for (const row of rows) {
    await ctx.db.patch(
      'chatroom_ephemeralStartRequests',
      row._id,
      terminalPatch(stepsWithNoHost(now), 'claim-host', 'no-host', now)
    );
  }
  return rows.length > 0;
}

/** Requeue a lost claim, or fail it once the third claim is lost. */
async function expireLeases(ctx: MutationCtx, now: number): Promise<boolean> {
  const rows = await ctx.db
    .query('chatroom_ephemeralStartRequests')
    .withIndex('by_status_leaseExpiresAt', (q) =>
      q.eq('status', 'claimed').lte('leaseExpiresAt', now)
    )
    .take(EPHEMERAL_START_SWEEP_BATCH);
  const runningRows = await ctx.db
    .query('chatroom_ephemeralStartRequests')
    .withIndex('by_status_leaseExpiresAt', (q) =>
      q.eq('status', 'running').lte('leaseExpiresAt', now)
    )
    .take(EPHEMERAL_START_SWEEP_BATCH);
  const candidates = [...rows, ...runningRows];

  for (const row of candidates) {
    if (row.attemptCount >= EPHEMERAL_START_MAX_ATTEMPTS) {
      const failedStep = activeStepOf(row);
      await ctx.db.patch(
        'chatroom_ephemeralStartRequests',
        row._id,
        terminalPatch(stepsWithFailure(row.steps, failedStep, now), failedStep, 'host-lost', now)
      );
      continue;
    }
    await ctx.db.patch('chatroom_ephemeralStartRequests', row._id, requeuePatch(now));
  }
  return candidates.length > 0;
}

/**
 * Expire a claimed run. A live host that keeps renewing still reaches this
 * branch, so the category is `setup-timeout` and the request never requeues.
 */
async function expireRuns(ctx: MutationCtx, now: number): Promise<boolean> {
  const claimed = await ctx.db
    .query('chatroom_ephemeralStartRequests')
    .withIndex('by_status_runDeadline', (q) => q.eq('status', 'claimed').lte('runDeadline', now))
    .take(EPHEMERAL_START_SWEEP_BATCH);
  const running = await ctx.db
    .query('chatroom_ephemeralStartRequests')
    .withIndex('by_status_runDeadline', (q) => q.eq('status', 'running').lte('runDeadline', now))
    .take(EPHEMERAL_START_SWEEP_BATCH);
  const candidates = [...claimed, ...running];

  for (const row of candidates) {
    const failedStep = activeStepOf(row);
    await ctx.db.patch(
      'chatroom_ephemeralStartRequests',
      row._id,
      terminalPatch(stepsWithFailure(row.steps, failedStep, now), failedStep, 'setup-timeout', now)
    );
  }
  return candidates.length > 0;
}

/** Delete terminal requests past their seven-day retention, unless a setup still references them. */
async function deleteExpired(ctx: MutationCtx, now: number): Promise<boolean> {
  const rows = await ctx.db
    .query('chatroom_ephemeralStartRequests')
    // A live row has no `expiresAt`. The lower bound excludes the undefined
    // entries an optional index field carries, so a live row is never deleted.
    .withIndex('by_expiresAt', (q) => q.gt('expiresAt', 0).lt('expiresAt', now))
    .take(EPHEMERAL_START_SWEEP_BATCH);
  for (const row of rows) {
    if (row.expiresAt === undefined) continue;

    // The child derives its phase and its retry guard from this request. Keep it
    // while its setup exists: renewing the window moves the row out of this scan,
    // so the batch always makes progress and cannot loop on the same rows.
    const setup = await ctx.db
      .query('chatroom_ephemeralSetups')
      .withIndex('by_startRequestId', (q) => q.eq('startRequestId', row._id))
      .first();
    if (setup !== null) {
      await ctx.db.patch('chatroom_ephemeralStartRequests', row._id, {
        expiresAt: now + EPHEMERAL_START_RETENTION_MS,
      });
      continue;
    }

    await ctx.db.delete('chatroom_ephemeralStartRequests', row._id);
  }
  return rows.length > 0;
}

/**
 * Requeue a claimed delete whose lease expired, or fail it at the attempt
 * limit. The host may still finish the work; the acknowledgement accepts a
 * stale claim.
 */
async function expireClaimedDeletes(ctx: MutationCtx, now: number): Promise<boolean> {
  const rows = await ctx.db
    .query('chatroom_ephemeralSetups')
    .withIndex('by_deleteState_deleteLeaseExpiresAt', (q) =>
      q.eq('deleteState', 'claimed').lte('deleteLeaseExpiresAt', now)
    )
    .take(EPHEMERAL_START_SWEEP_BATCH);

  for (const row of rows) {
    if ((row.deleteAttemptCount ?? 0) >= EPHEMERAL_DELETE_MAX_ATTEMPTS) {
      await ctx.db.patch('chatroom_ephemeralSetups', row._id, {
        deleteState: 'failed',
        deleteError: EPHEMERAL_DELETE_HOST_LOST,
        deleteLeaseExpiresAt: undefined,
        updatedAt: now,
      });
      continue;
    }
    await ctx.db.patch('chatroom_ephemeralSetups', row._id, {
      deleteState: 'requested',
      deleteRequestedAt: now,
      deleteLeaseExpiresAt: undefined,
      updatedAt: now,
    });
  }
  return rows.length > 0;
}

/** Fail a requested delete that no host claimed in the queue window. */
async function expireRequestedDeletes(ctx: MutationCtx, now: number): Promise<boolean> {
  const rows = await ctx.db
    .query('chatroom_ephemeralSetups')
    .withIndex('by_deleteState_deleteRequestedAt', (q) =>
      q.eq('deleteState', 'requested').lte('deleteRequestedAt', now - EPHEMERAL_DELETE_DEADLINE_MS)
    )
    .take(EPHEMERAL_START_SWEEP_BATCH);
  for (const row of rows) {
    await ctx.db.patch('chatroom_ephemeralSetups', row._id, {
      deleteState: 'failed',
      deleteError: EPHEMERAL_DELETE_HOST_OFFLINE,
      deleteLeaseExpiresAt: undefined,
      updatedAt: now,
    });
  }
  return rows.length > 0;
}

/**
 * Schedule a dispatch for a pending run whose phase is ready. A run on an
 * inactive or deleting child, or one abandoned past its TTL, settles here with
 * a stored reason and clears the marker.
 */
// fallow-ignore-next-line complexity
async function rescuePendingRuns(ctx: MutationCtx, now: number): Promise<boolean> {
  const rows = await ctx.db
    .query('chatroom_ephemeralSetups')
    .withIndex('by_runRequestedAt', (q) =>
      q.lte('runRequestedAt', now - EPHEMERAL_RUN_DISPATCH_GRACE_MS)
    )
    .take(EPHEMERAL_RUN_SWEEP_BATCH);
  let worked = false;
  for (const row of rows) {
    const requestedAt = row.runRequestedAt;
    if (requestedAt === undefined) continue;
    const chatroom = await ctx.db.get('chatroom_rooms', row.chatroomId);
    const expired = now - requestedAt > EPHEMERAL_RUN_PENDING_TTL_MS;
    if (
      chatroom === null ||
      chatroom.status !== 'active' ||
      row.deleteState !== undefined ||
      expired
    ) {
      await ctx.db.patch('chatroom_ephemeralSetups', row._id, {
        runRequestedAt: undefined,
        runSkippedAt: now,
        runSkipReason: expired ? 'expired' : 'chatroom-not-active',
        updatedAt: now,
      });
      worked = true;
      continue;
    }
    const phase = await resolveEphemeralPhase(ctx, row);
    if (phase !== 'ready') continue;
    await ctx.scheduler.runAfter(0, internal.ephemeralRuns.dispatch, {
      chatroomId: row.chatroomId,
    });
    worked = true;
  }
  return worked;
}

/**
 * Schedule a dispatch for a pending first message whose phase is ready. One on
 * an inactive or deleting child, or one abandoned past its TTL, settles here
 * with a stored reason and clears the marker and content.
 */
// fallow-ignore-next-line complexity
async function rescuePendingFirstMessages(ctx: MutationCtx, now: number): Promise<boolean> {
  const rows = await ctx.db
    .query('chatroom_ephemeralSetups')
    .withIndex('by_firstMessageRequestedAt', (q) =>
      // Pending markers are epoch milliseconds. The lower bound keeps the scan
      // to rows that carry a marker: an absent field compares below a number.
      q
        .gte('firstMessageRequestedAt', 0)
        .lte('firstMessageRequestedAt', now - EPHEMERAL_RUN_DISPATCH_GRACE_MS)
    )
    .take(EPHEMERAL_RUN_SWEEP_BATCH);
  let worked = false;
  for (const row of rows) {
    // The rescue rule mirrors `rescuePendingRuns`. The two markers stay separate.
    // fallow-ignore-next-line code-duplication
    const requestedAt = row.firstMessageRequestedAt;
    if (requestedAt === undefined) continue;
    const chatroom = await ctx.db.get('chatroom_rooms', row.chatroomId);
    const expired = now - requestedAt > EPHEMERAL_RUN_PENDING_TTL_MS;
    if (
      chatroom === null ||
      chatroom.status !== 'active' ||
      row.deleteState !== undefined ||
      expired
    ) {
      await ctx.db.patch('chatroom_ephemeralSetups', row._id, {
        firstMessageRequestedAt: undefined,
        firstMessageContent: undefined,
        firstMessageCodesketches: undefined,
        firstMessageSkippedAt: now,
        firstMessageSkipReason: expired ? 'expired' : 'chatroom-not-active',
        updatedAt: now,
      });
      worked = true;
      continue;
    }
    const phase = await resolveEphemeralPhase(ctx, row);
    if (phase !== 'ready') continue;
    await ctx.scheduler.runAfter(0, internal.ephemeralRuns.dispatch, {
      chatroomId: row.chatroomId,
    });
    worked = true;
  }
  return worked;
}

/**
 * Schedule a dispatch for a pending message wake whose phase is ready. One on
 * an inactive or deleting child, or one abandoned past its TTL, clears the
 * marker and keeps the stored message.
 */
// fallow-ignore-next-line complexity
async function rescuePendingMessageWakes(ctx: MutationCtx, now: number): Promise<boolean> {
  const rows = await ctx.db
    .query('chatroom_ephemeralSetups')
    .withIndex('by_messageWakeRequestedAt', (q) =>
      // Pending markers are epoch milliseconds. The lower bound keeps the scan
      // to rows that carry a marker: an absent field compares below a number.
      q
        .gte('messageWakeRequestedAt', 0)
        .lte('messageWakeRequestedAt', now - EPHEMERAL_RUN_DISPATCH_GRACE_MS)
    )
    .take(EPHEMERAL_RUN_SWEEP_BATCH);
  let worked = false;
  for (const row of rows) {
    // The rescue rule mirrors `rescuePendingRuns`. The two markers stay separate.
    // fallow-ignore-next-line code-duplication
    const requestedAt = row.messageWakeRequestedAt;
    if (requestedAt === undefined) continue;
    const chatroom = await ctx.db.get('chatroom_rooms', row.chatroomId);
    const expired = now - requestedAt > EPHEMERAL_RUN_PENDING_TTL_MS;
    if (
      chatroom === null ||
      chatroom.status !== 'active' ||
      row.deleteState !== undefined ||
      expired
    ) {
      await ctx.db.patch('chatroom_ephemeralSetups', row._id, {
        messageWakeRequestedAt: undefined,
        updatedAt: now,
      });
      worked = true;
      continue;
    }
    const phase = await resolveEphemeralPhase(ctx, row);
    if (phase !== 'ready') continue;
    await ctx.scheduler.runAfter(0, internal.ephemeralRuns.dispatch, {
      chatroomId: row.chatroomId,
    });
    worked = true;
  }
  return worked;
}

/** Delete presence rows of hosts that stopped reporting a day ago. */
async function deleteStaleHosts(ctx: MutationCtx, now: number): Promise<boolean> {
  const rows = await ctx.db
    .query('chatroom_fleetHosts')
    .withIndex('by_lastSeenAt', (q) => q.lt('lastSeenAt', now - FLEET_HOST_RETENTION_MS))
    .take(100);
  for (const row of rows) {
    await ctx.db.delete('chatroom_fleetHosts', row._id);
  }
  return rows.length > 0;
}

/**
 * Run one sweep pass. `didWork` tells the Convex mutation whether a bounded
 * batch was consumed and another pass should be scheduled.
 *
 * The run deadline is checked before the lease. `renew` clamps the lease to the
 * run deadline, so at the deadline both timestamps have passed. The run
 * deadline must win: it is the absolute ten-minute cap and it never requeues.
 */
// fallow-ignore-next-line complexity
export async function sweepEphemeralStarts(
  ctx: MutationCtx,
  now: number
): Promise<{ didWork: boolean }> {
  const queued = await expireQueued(ctx, now);
  const runs = await expireRuns(ctx, now);
  const leases = await expireLeases(ctx, now);
  const claimedDeletes = await expireClaimedDeletes(ctx, now);
  const requestedDeletes = await expireRequestedDeletes(ctx, now);
  const retention = await deleteExpired(ctx, now);
  const presence = await deleteStaleHosts(ctx, now);
  const pendingRuns = await rescuePendingRuns(ctx, now);
  const pendingFirstMessages = await rescuePendingFirstMessages(ctx, now);
  const pendingMessageWakes = await rescuePendingMessageWakes(ctx, now);
  return {
    didWork:
      queued ||
      leases ||
      runs ||
      claimedDeletes ||
      requestedDeletes ||
      retention ||
      presence ||
      pendingRuns ||
      pendingFirstMessages ||
      pendingMessageWakes,
  };
}
