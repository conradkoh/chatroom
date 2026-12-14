/**
 * Ephemeral start request — host presence, claim, lease, step and terminal.
 *
 * A fleet host is not a registered machine, so these calls are owner-scoped
 * rather than machine-scoped. The first host of the owner that claims a queued
 * request runs it. Every later host sees a claimed row and gets `null`.
 *
 * The run deadline is set once, at claim. `renew` extends only the lease, so a
 * live host that runs too long is still swept to `setup-timeout`.
 */

import { ConvexError } from 'convex/values';

import { BACKEND_ERROR_CODES } from '../../../../config/errorCodes';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import {
  EPHEMERAL_START_ERROR_MESSAGES,
  EPHEMERAL_START_LEASE_MS,
  EPHEMERAL_START_RETENTION_MS,
  EPHEMERAL_START_RUN_DEADLINE_MS,
  MAX_FLEET_HOST_LENGTH,
  isTerminalStartStatus,
  isTimeError,
  isValidFleetHostValue,
  requiresFailedStep,
  stepIndex,
} from '../../entities/ephemeral-start';
import type {
  EphemeralStartError,
  EphemeralStartStep,
  EphemeralStartStepId,
  EphemeralStartStepState,
} from '../../entities/ephemeral-start';
import { MAX_MACHINE_ID_LENGTH, isValidMachineId } from '../../entities/machine';
import { revokeMachineCredentialsForUser } from '../machine/machine-credential';

/** How often an idle host refreshes its presence row. */
const FLEET_HOST_PRESENCE_WRITE_MS = 10_000;

type StartRequestRow = Doc<'chatroom_ephemeralStartRequests'>;

/** The ephemeral chatroom facts a claimed request needs for its workspace copy. */
export interface ClaimedStartSetup {
  chatroomId: Id<'chatroom_rooms'>;
  parentChatroomId: Id<'chatroom_rooms'>;
  sourceMachineId: string;
  sourceWorkingDir: string;
}

/** The minimal claim the host needs to run one create. */
export interface ClaimedStartRequest {
  requestId: Id<'chatroom_ephemeralStartRequests'>;
  attemptCount: number;
  machineId?: string;
  runDeadline?: number;
  setup?: ClaimedStartSetup;
}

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

function notAuthorized(message: string): ConvexError<{ code: string; message: string }> {
  return new ConvexError({ code: BACKEND_ERROR_CODES.NOT_AUTHORIZED, message });
}

function assertHostValue(value: string, field: string): void {
  if (!isValidFleetHostValue(value)) {
    throw validationError(`${field} must be between 1 and ${MAX_FLEET_HOST_LENGTH} characters`, [
      field,
    ]);
  }
}

/** Patch one step in the stored array. */
function patchStep(
  steps: readonly EphemeralStartStep[],
  step: EphemeralStartStepId,
  state: EphemeralStartStepState,
  now: number
): EphemeralStartStep[] {
  return steps.map((entry) => {
    if (entry.id !== step) return entry;
    const startedAt = entry.startedAt ?? now;
    if (state === 'running') {
      return { id: entry.id, state, startedAt };
    }
    return { id: entry.id, state, startedAt, finishedAt: now };
  });
}

/** A queued row has six pending steps; a claim marks the first one succeeded. */
function claimedSteps(steps: readonly EphemeralStartStep[], now: number): EphemeralStartStep[] {
  return steps.map((entry, index) =>
    index === 0 ? { id: entry.id, state: 'succeeded', startedAt: now, finishedAt: now } : entry
  );
}

/**
 * Forward-only step guard. Every earlier step must be succeeded, and a step
 * that already failed or was skipped never changes again. A repeated
 * `succeeded` is accepted so a retried report is idempotent.
 */
// fallow-ignore-next-line complexity
function stepProblem(
  row: StartRequestRow,
  step: EphemeralStartStepId,
  state: EphemeralStartStepState
): string | null {
  const index = stepIndex(step);
  if (index === 0) return 'The host claim already owns the claim-host step';
  const earlier = row.steps.find(
    (entry, position) => position < index && entry.state !== 'succeeded'
  );
  if (earlier !== undefined) return `Step ${earlier.id} has not succeeded yet`;
  const current = row.steps[index];
  if (current === undefined) return `Unknown step ${step}`;
  if (current.state === 'failed' || current.state === 'skipped') {
    return `Step ${step} is already ${current.state}`;
  }
  if (current.state === 'succeeded' && state !== 'succeeded') {
    return `Step ${step} already succeeded`;
  }
  return null;
}

function assertStepCanMove(
  row: StartRequestRow,
  step: EphemeralStartStepId,
  state: EphemeralStartStepState
): void {
  if (isTerminalStartStatus(row.status)) return;
  const problem = stepProblem(row, step, state);
  if (problem !== null) throw validationError(problem, ['step']);
}

/** Load a row and reject a caller that does not own it. */
async function loadOwnedRow(
  ctx: MutationCtx,
  userId: Id<'users'>,
  requestId: Id<'chatroom_ephemeralStartRequests'>
): Promise<StartRequestRow | null> {
  const row = await ctx.db.get('chatroom_ephemeralStartRequests', requestId);
  if (row === null) return null;
  if (row.userId !== userId) throw notAuthorized('Not authorized for this start request');
  return row;
}

/**
 * Upsert one fleet host presence row. An idle host writes at most once per ten
 * seconds, so a five-second poll cannot spam the table.
 *
 * `servedMachineId` is tri-state: a string advertises the machine the host runs
 * beside, `null` clears it because the host has no machine, and `undefined`
 * leaves the stored value alone (a lease renew cannot know the machine).
 */
// fallow-ignore-next-line complexity
async function touchFleetHost(
  ctx: MutationCtx,
  input: {
    userId: Id<'users'>;
    hostId: string;
    hostName: string;
    servedMachineId?: string | null;
    now: number;
  }
): Promise<void> {
  assertHostValue(input.hostId, 'hostId');
  assertHostValue(input.hostName, 'hostName');
  if (input.servedMachineId !== undefined && input.servedMachineId !== null) {
    if (!isValidMachineId(input.servedMachineId)) {
      throw validationError(
        `servedMachineId must be between 1 and ${MAX_MACHINE_ID_LENGTH} characters`,
        ['servedMachineId']
      );
    }
  }

  const existing = await ctx.db
    .query('chatroom_fleetHosts')
    .withIndex('by_userId_fleetHostId', (q) =>
      q.eq('userId', input.userId).eq('fleetHostId', input.hostId)
    )
    .first();

  if (existing === null) {
    await ctx.db.insert('chatroom_fleetHosts', {
      userId: input.userId,
      fleetHostId: input.hostId,
      hostName: input.hostName,
      lastSeenAt: input.now,
      createdAt: input.now,
      ...(typeof input.servedMachineId === 'string'
        ? { servedMachineId: input.servedMachineId }
        : {}),
    });
    return;
  }

  const servedChanged =
    input.servedMachineId !== undefined &&
    (existing.servedMachineId ?? null) !== input.servedMachineId;
  if (!servedChanged && input.now - existing.lastSeenAt < FLEET_HOST_PRESENCE_WRITE_MS) return;
  await ctx.db.patch('chatroom_fleetHosts', existing._id, {
    hostName: input.hostName,
    lastSeenAt: input.now,
    ...(input.servedMachineId === undefined
      ? {}
      : { servedMachineId: input.servedMachineId ?? undefined }),
  });
}

/**
 * Claim the owner's oldest unexpired queued request. Returns `null` when no
 * request is queued. A second host sees the claimed row and gets `null`.
 */
// fallow-ignore-next-line complexity
export async function claimNextStartRequest(
  ctx: MutationCtx,
  input: {
    userId: Id<'users'>;
    hostId: string;
    hostName: string;
    sessionId: string;
    servedMachineId?: string | null;
  }
): Promise<ClaimedStartRequest | null> {
  const now = Date.now();
  await touchFleetHost(ctx, {
    userId: input.userId,
    hostId: input.hostId,
    hostName: input.hostName,
    ...(input.servedMachineId === undefined ? {} : { servedMachineId: input.servedMachineId }),
    now,
  });

  // Convex cannot express "targeted to me or untargeted" in one index range,
  // so read a bounded batch and pick the first eligible row. An untargeted
  // request behind a targeted one stays claimable.
  const batch = await ctx.db
    .query('chatroom_ephemeralStartRequests')
    .withIndex('by_userId_status_queueDeadline', (q) =>
      q.eq('userId', input.userId).eq('status', 'queued').gt('queueDeadline', now)
    )
    .order('asc')
    .take(20);
  const row = batch.find(
    (candidate) => candidate.targetHostId === undefined || candidate.targetHostId === input.hostId
  );
  if (row === undefined) return null;

  const attemptCount = row.attemptCount + 1;
  await ctx.db.patch('chatroom_ephemeralStartRequests', row._id, {
    status: 'claimed',
    hostId: input.hostId,
    hostName: input.hostName,
    claimedBySessionId: input.sessionId,
    attemptCount,
    leaseExpiresAt: now + EPHEMERAL_START_LEASE_MS,
    runDeadline: now + EPHEMERAL_START_RUN_DEADLINE_MS,
    currentStep: 'prepare-image',
    steps: claimedSteps(row.steps, now),
    updatedAt: now,
  });

  // The host needs the copy source for an ephemeral setup. The request row
  // itself carries no workload reference, so the setup is joined here.
  const setup = await ctx.db
    .query('chatroom_ephemeralSetups')
    .withIndex('by_startRequestId', (q) => q.eq('startRequestId', row._id))
    .first();

  return {
    requestId: row._id,
    attemptCount,
    ...(row.machineId === undefined ? {} : { machineId: row.machineId }),
    runDeadline: now + EPHEMERAL_START_RUN_DEADLINE_MS,
    ...(setup === null
      ? {}
      : {
          setup: {
            chatroomId: setup.chatroomId,
            parentChatroomId: setup.parentChatroomId,
            sourceMachineId: setup.sourceMachineId,
            sourceWorkingDir: setup.sourceWorkingDir,
          },
        }),
  };
}

/**
 * Extend the lease of one claim. The run deadline never moves, so a renewing
 * host cannot postpone `setup-timeout`.
 */
// fallow-ignore-next-line complexity
export async function renewStartLease(
  ctx: MutationCtx,
  input: {
    userId: Id<'users'>;
    requestId: Id<'chatroom_ephemeralStartRequests'>;
    sessionId: string;
  }
): Promise<{ leaseExpiresAt: number } | null> {
  const row = await loadOwnedRow(ctx, input.userId, input.requestId);
  if (row === null) return null;
  if (row.status !== 'claimed' && row.status !== 'running') return null;
  if (row.claimedBySessionId !== input.sessionId) {
    throw notAuthorized('Another session holds this start request');
  }
  if (row.runDeadline === undefined) return null;

  const now = Date.now();
  const leaseExpiresAt = Math.min(now + EPHEMERAL_START_LEASE_MS, row.runDeadline);
  await ctx.db.patch('chatroom_ephemeralStartRequests', row._id, {
    leaseExpiresAt,
    updatedAt: now,
  });

  if (row.hostId !== undefined && row.hostName !== undefined) {
    await touchFleetHost(ctx, {
      userId: input.userId,
      hostId: row.hostId,
      hostName: row.hostName,
      now,
    });
  }

  return { leaseExpiresAt };
}

/**
 * Record one step transition from the claim holder. Late calls on a terminal
 * request return `ignored`. A cancelled archive may retain a machine id for cleanup.
 */
// fallow-ignore-next-line complexity
export async function reportStartStep(
  ctx: MutationCtx,
  input: {
    userId: Id<'users'>;
    requestId: Id<'chatroom_ephemeralStartRequests'>;
    sessionId: string;
    step: EphemeralStartStepId;
    state: 'running' | 'succeeded' | 'skipped';
    machineId?: string;
  }
): Promise<{ ok: true; ignored?: boolean }> {
  const row = await loadOwnedRow(ctx, input.userId, input.requestId);
  if (row === null) return { ok: true, ignored: true };
  if (isTerminalStartStatus(row.status)) {
    if (row.status === 'cancelled' && input.machineId !== undefined) {
      if (row.claimedBySessionId !== input.sessionId) {
        throw notAuthorized('Another session holds this start request');
      }
      await preserveCancelledArchiveMachine(ctx, row, input.userId, input.machineId);
    }
    return { ok: true, ignored: true };
  }
  if (row.claimedBySessionId !== input.sessionId) {
    throw notAuthorized('Another session holds this start request');
  }
  if (input.machineId !== undefined) assertValidStartMachineId(input.machineId);

  assertStepCanMove(row, input.step, input.state);

  const now = Date.now();
  const steps = patchStep(row.steps, input.step, input.state, now);
  // Derive the current step from the array, never from the reported step. A
  // replayed earlier report then cannot move the pointer backwards.
  const currentStep = steps.find(
    (entry) => entry.state === 'pending' || entry.state === 'running'
  )?.id;
  await ctx.db.patch('chatroom_ephemeralStartRequests', row._id, {
    status: 'running',
    steps,
    ...(currentStep === undefined ? { currentStep: undefined } : { currentStep }),
    ...(input.machineId === undefined ? {} : { machineId: input.machineId }),
    updatedAt: now,
  });

  return { ok: true };
}

/** Reject a machine identifier that cannot cross the host boundary. */
function assertValidStartMachineId(machineId: string): void {
  if (isValidMachineId(machineId)) return;
  throw validationError(`machineId must be between 1 and ${MAX_MACHINE_ID_LENGTH} characters`, [
    'machineId',
  ]);
}

/** Return whether a setup has an active archive cleanup request. */
function isArchiveCleanupSetup(
  setup: Doc<'chatroom_ephemeralSetups'> | null
): setup is Doc<'chatroom_ephemeralSetups'> {
  return setup !== null && setup.cleanupKind === 'archive' && setup.deleteState !== undefined;
}

/** Keep a machine reported after archive available to the host cleanup queue. */
async function preserveCancelledArchiveMachine(
  ctx: MutationCtx,
  row: StartRequestRow,
  userId: Id<'users'>,
  machineId: string
): Promise<void> {
  assertValidStartMachineId(machineId);

  const setup = await ctx.db
    .query('chatroom_ephemeralSetups')
    .withIndex('by_startRequestId', (q) => q.eq('startRequestId', row._id))
    .first();
  if (!isArchiveCleanupSetup(setup)) return;
  if (setup.machineId !== undefined && setup.machineId !== machineId) {
    throw validationError('The cancelled start reported a different machineId', ['machineId']);
  }
  await ctx.db.patch('chatroom_ephemeralSetups', setup._id, {
    machineId,
    updatedAt: Date.now(),
  });
  // Revoke an already-issued credential now. The cleanup acknowledgement also
  // revokes credentials, which covers a token minted after this report.
  await revokeMachineCredentialsForUser(ctx, machineId, userId, 'machine-deleted');
}

/** Mark the failed step, when the category has one, and store the fixed copy. */
// fallow-ignore-next-line complexity
function failedPatch(
  row: StartRequestRow,
  outcome: { errorCategory: EphemeralStartError; failedStep?: EphemeralStartStepId },
  now: number
) {
  if (isTimeError(outcome.errorCategory)) {
    throw validationError('A host cannot report a time-based failure', ['errorCategory']);
  }
  const needsStep = requiresFailedStep(outcome.errorCategory);
  if (needsStep && outcome.failedStep === undefined) {
    throw validationError('This error category needs a failed step', ['failedStep']);
  }
  if (!needsStep && outcome.failedStep !== undefined) {
    throw validationError('A workspace failure has no failed step', ['failedStep']);
  }
  if (outcome.failedStep === 'claim-host') {
    // The claim itself records this step as succeeded, so a failure here would
    // make the step table dishonest.
    throw validationError('A host cannot fail the claim step', ['failedStep']);
  }
  const steps =
    outcome.failedStep === undefined
      ? row.steps
      : patchStep(row.steps, outcome.failedStep, 'failed', now);
  return {
    status: 'failed' as const,
    steps,
    currentStep: undefined,
    ...(outcome.failedStep === undefined ? {} : { failedStep: outcome.failedStep }),
    errorCategory: outcome.errorCategory,
    errorMessage: EPHEMERAL_START_ERROR_MESSAGES[outcome.errorCategory],
    completedAt: now,
    expiresAt: now + EPHEMERAL_START_RETENTION_MS,
    updatedAt: now,
  };
}

/**
 * Write the terminal outcome for one claimed request. `ready` requires every
 * step succeeded and a machine id. A cancelled archive keeps a late machine id for cleanup.
 */
// fallow-ignore-next-line complexity
export async function completeStartRequest(
  ctx: MutationCtx,
  input: {
    userId: Id<'users'>;
    requestId: Id<'chatroom_ephemeralStartRequests'>;
    sessionId: string;
    outcome:
      | { status: 'ready'; machineId: string }
      | {
          status: 'failed';
          errorCategory: EphemeralStartError;
          failedStep?: EphemeralStartStepId;
        };
  }
): Promise<{ ok: true; ignored?: boolean; chatroomId?: Id<'chatroom_rooms'> }> {
  const row = await loadOwnedRow(ctx, input.userId, input.requestId);
  if (row === null) return { ok: true, ignored: true };

  if (isTerminalStartStatus(row.status)) {
    if (row.status === 'cancelled' && input.outcome.status === 'ready') {
      if (row.claimedBySessionId !== input.sessionId) {
        throw notAuthorized('Another session holds this start request');
      }
      await preserveCancelledArchiveMachine(ctx, row, input.userId, input.outcome.machineId);
    }
    return { ok: true, ignored: true };
  }
  if (row.claimedBySessionId !== input.sessionId) {
    throw notAuthorized('Another session holds this start request');
  }

  const now = Date.now();

  if (input.outcome.status === 'failed') {
    await ctx.db.patch(
      'chatroom_ephemeralStartRequests',
      row._id,
      failedPatch(row, input.outcome, now)
    );
    await syncSetupMachineId(ctx, row._id, row.machineId, now);
    return { ok: true };
  }

  const { machineId } = input.outcome;
  if (!isValidMachineId(machineId)) {
    throw validationError(`machineId must be between 1 and ${MAX_MACHINE_ID_LENGTH} characters`, [
      'machineId',
    ]);
  }
  if (row.steps.some((step) => step.state !== 'succeeded')) {
    throw validationError('Every step must succeed before the request is ready', ['steps']);
  }

  await ctx.db.patch('chatroom_ephemeralStartRequests', row._id, {
    status: 'ready',
    machineId,
    currentStep: undefined,
    completedAt: now,
    expiresAt: now + EPHEMERAL_START_RETENTION_MS,
    updatedAt: now,
  });
  await syncSetupMachineId(ctx, row._id, machineId, now);

  // The ready owner is the dispatch target for a pending run.
  const setup = await ctx.db
    .query('chatroom_ephemeralSetups')
    .withIndex('by_startRequestId', (q) => q.eq('startRequestId', row._id))
    .first();
  return { ok: true, ...(setup === null ? {} : { chatroomId: setup.chatroomId }) };
}

/**
 * Cancel one live start. The request becomes terminal and a recorded machine
 * credential is revoked, so a late report and a late registration cannot
 * resurrect the machine. The stored steps stay for audit.
 */
export async function cancelEphemeralStart(
  ctx: MutationCtx,
  input: {
    userId: Id<'users'>;
    requestId: Id<'chatroom_ephemeralStartRequests'>;
    now: number;
  }
): Promise<{ ok: true; ignored?: boolean }> {
  const row = await loadOwnedRow(ctx, input.userId, input.requestId);
  if (row === null || isTerminalStartStatus(row.status)) return { ok: true, ignored: true };
  if (row.machineId !== undefined) {
    // Owner-scoped: a recorded id cannot revoke another user's machine token.
    await revokeMachineCredentialsForUser(ctx, row.machineId, input.userId, 'machine-deleted');
  }
  await ctx.db.patch('chatroom_ephemeralStartRequests', row._id, {
    status: 'cancelled',
    currentStep: undefined,
    leaseExpiresAt: undefined,
    runDeadline: undefined,
    completedAt: input.now,
    expiresAt: input.now + EPHEMERAL_START_RETENTION_MS,
    updatedAt: input.now,
  });
  return { ok: true };
}

/**
 * Copy the machine id onto the setup row so delete can find the machine. The
 * phase is still derived at read time; no phase field is written.
 */
async function syncSetupMachineId(
  ctx: MutationCtx,
  requestId: Id<'chatroom_ephemeralStartRequests'>,
  machineId: string | undefined,
  now: number
): Promise<void> {
  const setup = await ctx.db
    .query('chatroom_ephemeralSetups')
    .withIndex('by_startRequestId', (q) => q.eq('startRequestId', requestId))
    .first();
  if (setup === null) return;
  await ctx.db.patch('chatroom_ephemeralSetups', setup._id, {
    ...(machineId === undefined ? {} : { machineId }),
    updatedAt: now,
  });
}
