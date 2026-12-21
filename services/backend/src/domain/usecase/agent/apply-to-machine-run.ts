/**
 * Apply to machine run lifecycle: start, scheduled step, cancel, dismiss,
 * sweep, and read views.
 *
 * One run is one machine-wide apply from one source chatroom. `start` inserts
 * the run in `discovering` and schedules the first step. The scheduled step
 * either pages workspace rows into one pending job per eligible chatroom or
 * executes exactly one pending job. Each job step commits the target writes,
 * the job outcome, and the run counters in one transaction, so a failed target
 * rolls back and stays pending for the sweep to retry.
 *
 * The sweep restarts dead scheduler chains, fails a persistently stuck target
 * or run after bounded restarts, and deletes expired terminal runs and jobs in
 * batches. It is registered in `convex/crons.ts` every minute.
 */

import type { PaginationOptions, PaginationResult } from 'convex/server';

import {
  APPLY_TO_MACHINE_MESSAGES,
  applyToMachineDisplayName,
  applyToMachineSourceDigest,
  executeApplyToMachineTarget,
  isOwnedActiveMainRoom,
  resolveApplyToMachineSource,
  type ApplyToMachineUnavailable,
} from './apply-to-machine';
import { internal } from '../../../../convex/_generated/api';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import {
  APPLY_TO_MACHINE_DISCOVERY_PAGE_SIZE,
  APPLY_TO_MACHINE_MAX_RESTARTS,
  APPLY_TO_MACHINE_RETENTION_MS,
  APPLY_TO_MACHINE_RUN_STALE_AFTER_MS,
  APPLY_TO_MACHINE_SWEEP_BATCH,
  APPLY_TO_MACHINE_TARGET_DELETE_BATCH,
  isActiveApplyToMachineRunStatus,
  isChangedApplyToMachineOutcome,
  type ApplyToMachineFailedRole,
  type ApplyToMachineJobStatus,
  type ApplyToMachineRunStatus,
  type ApplyToMachineTargetOutcome,
} from '../../entities/apply-to-machine';
import { getActiveTeamStructure, toAssignmentToken } from '../team/active-team-structure';
import { getPrimaryWorkspaceForChatroom } from '../workspace/get-primary-workspace-for-chatroom';

// ─── View contracts ──────────────────────────────────────────────────────────

export interface ApplyToMachineRunView {
  runId: Id<'chatroom_applyToMachineRuns'>;
  status: ApplyToMachineRunStatus;
  source: {
    teamStructureId: string;
    teamName: string;
    workspaceLabel: string;
    hasSavedSettings: boolean;
  };
  counts: {
    total: number;
    pending: number;
    changed: number;
    unchanged: number;
    skipped: number;
    failed: number;
  };
  canCancel: boolean;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
}

export interface ApplyToMachineJobView {
  chatroomId: Id<'chatroom_rooms'>;
  displayName: string;
  status: ApplyToMachineJobStatus;
  outcome?: ApplyToMachineTargetOutcome;
  reason?: string;
  failedRoles?: ApplyToMachineFailedRole[];
}

export type StartApplyToMachineResult =
  | { outcome: 'started'; runId: Id<'chatroom_applyToMachineRuns'> }
  | { outcome: 'existing'; runId: Id<'chatroom_applyToMachineRuns'> }
  | { outcome: 'in_progress' }
  | { outcome: 'unavailable'; unavailable: ApplyToMachineUnavailable };

export interface ApplyToMachineSweepResult {
  restarted: number;
  failedJobs: number;
  failedRuns: number;
  deletedJobs: number;
  deletedRuns: number;
  hasMore: boolean;
}

// ─── View mapping ────────────────────────────────────────────────────────────

function toApplyToMachineRunView(run: Doc<'chatroom_applyToMachineRuns'>): ApplyToMachineRunView {
  return {
    runId: run._id,
    status: run.status,
    source: {
      teamStructureId: run.sourceTeamStructureId,
      teamName: run.sourceTeamName,
      workspaceLabel: run.sourceWorkspaceLabel,
      hasSavedSettings: run.sourceHasSavedSettings,
    },
    counts: {
      total: run.totalTargets,
      pending: run.pendingTargets,
      changed: run.changedTargets,
      unchanged: run.unchangedTargets,
      skipped: run.skippedTargets,
      failed: run.failedTargets,
    },
    canCancel: isActiveApplyToMachineRunStatus(run.status),
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    ...(run.completedAt === undefined ? {} : { completedAt: run.completedAt }),
  };
}

function toApplyToMachineJobView(job: Doc<'chatroom_applyToMachineJobs'>): ApplyToMachineJobView {
  return {
    chatroomId: job.chatroomId,
    displayName: job.displayName,
    status: job.status,
    ...(job.outcome === undefined ? {} : { outcome: job.outcome }),
    ...(job.reason === undefined ? {} : { reason: job.reason }),
    ...(job.failedRoles === undefined ? {} : { failedRoles: job.failedRoles }),
  };
}

// ─── Start ───────────────────────────────────────────────────────────────────

// fallow-ignore-next-line complexity
export async function startApplyToMachine(
  ctx: MutationCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    workspaceId: Id<'chatroom_workspaces'>;
    requestedBy: Id<'users'>;
  }
): Promise<StartApplyToMachineResult> {
  const resolved = await resolveApplyToMachineSource(ctx, args);
  if (!resolved.ok) return { outcome: 'unavailable', unavailable: resolved.unavailable };
  const { source } = resolved;
  const { scope, entries } = source;
  const machineId = scope.machine.machineId;

  const active = await ctx.db
    .query('chatroom_applyToMachineRuns')
    .withIndex('by_machineId_completedAt', (q) =>
      q.eq('machineId', machineId).eq('completedAt', undefined)
    )
    .first();
  if (active) {
    const sameSource =
      active.sourceChatroomId === args.chatroomId &&
      active.sourceWorkspaceId === scope.workspace._id &&
      active.userId === args.requestedBy;
    return sameSource ? { outcome: 'existing', runId: active._id } : { outcome: 'in_progress' };
  }

  const sourceDigest = await applyToMachineSourceDigest({
    chatroomId: args.chatroomId,
    workspaceId: scope.workspace._id,
    machineId,
    team: scope.activeTeam,
    entries,
  });
  const now = Date.now();
  const runId = await ctx.db.insert('chatroom_applyToMachineRuns', {
    userId: args.requestedBy,
    sourceChatroomId: args.chatroomId,
    sourceWorkspaceId: scope.workspace._id,
    machineId,
    sourceTeamStructureId: scope.teamStructureId,
    sourceTeamName: source.sourceTeamName,
    sourceWorkspaceLabel: source.workspaceLabel,
    sourceHasSavedSettings: entries.length > 0,
    sourceDigest,
    status: 'discovering',
    totalTargets: 0,
    pendingTargets: 0,
    changedTargets: 0,
    unchangedTargets: 0,
    skippedTargets: 0,
    failedTargets: 0,
    restartCount: 0,
    createdAt: now,
    updatedAt: now,
  });
  await ctx.scheduler.runAfter(0, internal.applyToMachine.runStep, { runId });
  return { outcome: 'started', runId };
}

// ─── Scheduled step ──────────────────────────────────────────────────────────

function firstPendingJob(ctx: MutationCtx, runId: Id<'chatroom_applyToMachineRuns'>) {
  return ctx.db
    .query('chatroom_applyToMachineJobs')
    .withIndex('by_run_status_createdAt', (q) => q.eq('runId', runId).eq('status', 'pending'))
    .order('asc')
    .first();
}

async function completeRun(
  ctx: MutationCtx,
  run: Doc<'chatroom_applyToMachineRuns'>,
  now: number
): Promise<void> {
  await ctx.db.patch('chatroom_applyToMachineRuns', run._id, {
    status: 'complete',
    restartCount: 0,
    updatedAt: now,
    completedAt: now,
    expiresAt: now + APPLY_TO_MACHINE_RETENTION_MS,
  });
}

type CounterPatch = {
  changedTargets?: number;
  unchangedTargets?: number;
  skippedTargets?: number;
  failedTargets?: number;
};

/** Moves one unit out of pending: completes the run at zero, else schedules the next job. */
async function settlePendingTarget(
  ctx: MutationCtx,
  run: Doc<'chatroom_applyToMachineRuns'>,
  now: number,
  counters: CounterPatch
): Promise<void> {
  const pendingTargets = run.pendingTargets - 1;
  if (pendingTargets <= 0) {
    await ctx.db.patch('chatroom_applyToMachineRuns', run._id, {
      ...counters,
      pendingTargets: 0,
      status: 'complete',
      restartCount: 0,
      updatedAt: now,
      completedAt: now,
      expiresAt: now + APPLY_TO_MACHINE_RETENTION_MS,
    });
    return;
  }
  await ctx.db.patch('chatroom_applyToMachineRuns', run._id, {
    ...counters,
    pendingTargets,
    restartCount: 0,
    updatedAt: now,
  });
  await ctx.scheduler.runAfter(0, internal.applyToMachine.runStep, { runId: run._id });
}

/** One discovery page: insert one pending job per eligible chatroom on the machine. */
// fallow-ignore-next-line complexity
async function runDiscoveryStep(
  ctx: MutationCtx,
  run: Doc<'chatroom_applyToMachineRuns'>,
  now: number
): Promise<void> {
  const page = await ctx.db
    .query('chatroom_workspaces')
    .withIndex('by_machine_removedAt', (q) =>
      q.eq('machineId', run.machineId).eq('removedAt', undefined)
    )
    .paginate({
      numItems: APPLY_TO_MACHINE_DISCOVERY_PAGE_SIZE,
      cursor: run.discoveryCursor ?? null,
    });

  const seen = new Set<Id<'chatroom_rooms'>>();
  let inserted = 0;
  for (const workspaceRow of page.page) {
    const chatroomId = workspaceRow.chatroomId;
    if (chatroomId === run.sourceChatroomId || seen.has(chatroomId)) continue;
    seen.add(chatroomId);
    const existing = await ctx.db
      .query('chatroom_applyToMachineJobs')
      .withIndex('by_run_chatroom', (q) => q.eq('runId', run._id).eq('chatroomId', chatroomId))
      .first();
    if (existing) continue;
    const room = await ctx.db.get('chatroom_rooms', chatroomId);
    if (!room || !isOwnedActiveMainRoom(room, run.userId)) continue;
    const workspace = await getPrimaryWorkspaceForChatroom(ctx, chatroomId);
    if (!workspace || workspace.machineId !== run.machineId) continue;
    const activeTeam = await getActiveTeamStructure(ctx, chatroomId);
    await ctx.db.insert('chatroom_applyToMachineJobs', {
      runId: run._id,
      chatroomId,
      workspaceId: workspace._id,
      team: toAssignmentToken(activeTeam),
      displayName: applyToMachineDisplayName({
        room,
        chatroomId,
        activeTeamStructureId: activeTeam?.teamStructureId ?? null,
        sourceTeamName: run.sourceTeamName,
      }),
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    });
    inserted += 1;
  }

  const totalTargets = run.totalTargets + inserted;
  const pendingTargets = run.pendingTargets + inserted;

  if (!page.isDone) {
    await ctx.db.patch('chatroom_applyToMachineRuns', run._id, {
      discoveryCursor: page.continueCursor,
      totalTargets,
      pendingTargets,
      restartCount: 0,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.applyToMachine.runStep, { runId: run._id });
    return;
  }

  if (pendingTargets === 0) {
    await ctx.db.patch('chatroom_applyToMachineRuns', run._id, {
      discoveryCursor: undefined,
      totalTargets,
      pendingTargets,
      status: 'complete',
      restartCount: 0,
      updatedAt: now,
      completedAt: now,
      expiresAt: now + APPLY_TO_MACHINE_RETENTION_MS,
    });
    return;
  }

  await ctx.db.patch('chatroom_applyToMachineRuns', run._id, {
    discoveryCursor: undefined,
    totalTargets,
    pendingTargets,
    status: 'running',
    restartCount: 0,
    updatedAt: now,
  });
  await ctx.scheduler.runAfter(0, internal.applyToMachine.runStep, { runId: run._id });
}

function outcomeCounterPatch(
  run: Doc<'chatroom_applyToMachineRuns'>,
  outcome: ApplyToMachineTargetOutcome
): CounterPatch {
  if (isChangedApplyToMachineOutcome(outcome)) {
    return { changedTargets: run.changedTargets + 1 };
  }
  if (outcome === 'unchanged') return { unchangedTargets: run.unchangedTargets + 1 };
  if (outcome === 'skipped') return { skippedTargets: run.skippedTargets + 1 };
  return { failedTargets: run.failedTargets + 1 };
}

/** One job step: verify the source, execute one pending target, patch job and counters. */
// fallow-ignore-next-line complexity
async function runJobStep(
  ctx: MutationCtx,
  run: Doc<'chatroom_applyToMachineRuns'>,
  now: number
): Promise<void> {
  const resolved = await resolveApplyToMachineSource(ctx, {
    chatroomId: run.sourceChatroomId,
    workspaceId: run.sourceWorkspaceId,
    requestedBy: run.userId,
  });
  const staleSourcePatch = {
    status: 'stale_source' as const,
    restartCount: 0,
    updatedAt: now,
    completedAt: now,
    expiresAt: now + APPLY_TO_MACHINE_RETENTION_MS,
  };
  if (!resolved.ok) {
    await ctx.db.patch('chatroom_applyToMachineRuns', run._id, staleSourcePatch);
    return;
  }
  const source = resolved.source;
  const sourceDigest = await applyToMachineSourceDigest({
    chatroomId: run.sourceChatroomId,
    workspaceId: source.scope.workspace._id,
    machineId: source.scope.machine.machineId,
    team: source.scope.activeTeam,
    entries: source.entries,
  });
  if (sourceDigest !== run.sourceDigest) {
    await ctx.db.patch('chatroom_applyToMachineRuns', run._id, staleSourcePatch);
    return;
  }

  const job = await firstPendingJob(ctx, run._id);
  if (!job) {
    await completeRun(ctx, run, now);
    return;
  }

  const result = await executeApplyToMachineTarget(ctx, {
    run,
    job,
    source,
    requestedBy: run.userId,
    now,
  });
  await ctx.db.patch('chatroom_applyToMachineJobs', job._id, {
    status: 'done',
    outcome: result.outcome,
    ...(result.reason === undefined ? {} : { reason: result.reason }),
    ...(result.failedRoles === undefined ? {} : { failedRoles: result.failedRoles }),
    updatedAt: now,
    completedAt: now,
  });

  await settlePendingTarget(ctx, run, now, outcomeCounterPatch(run, result.outcome));
}

export async function runApplyToMachineStep(
  ctx: MutationCtx,
  args: { runId: Id<'chatroom_applyToMachineRuns'> }
): Promise<void> {
  const run = await ctx.db.get('chatroom_applyToMachineRuns', args.runId);
  if (!run || !isActiveApplyToMachineRunStatus(run.status)) return;
  const now = Date.now();
  if (run.status === 'discovering') {
    await runDiscoveryStep(ctx, run, now);
    return;
  }
  await runJobStep(ctx, run, now);
}

// ─── Cancel and dismiss ──────────────────────────────────────────────────────

export async function cancelApplyToMachineRun(
  ctx: MutationCtx,
  args: { runId: Id<'chatroom_applyToMachineRuns'>; userId: Id<'users'> }
): Promise<{ outcome: 'cancelled' | 'already_terminal' | 'not_found' }> {
  const run = await ctx.db.get('chatroom_applyToMachineRuns', args.runId);
  if (!run || run.userId !== args.userId) return { outcome: 'not_found' };
  if (!isActiveApplyToMachineRunStatus(run.status)) return { outcome: 'already_terminal' };
  const now = Date.now();
  await ctx.db.patch('chatroom_applyToMachineRuns', run._id, {
    status: 'cancelled',
    updatedAt: now,
    completedAt: now,
    expiresAt: now + APPLY_TO_MACHINE_RETENTION_MS,
  });
  return { outcome: 'cancelled' };
}

// fallow-ignore-next-line complexity
export async function dismissApplyToMachineRun(
  ctx: MutationCtx,
  args: { runId: Id<'chatroom_applyToMachineRuns'>; userId: Id<'users'> }
): Promise<{ outcome: 'dismissed' | 'still_running' | 'not_found' }> {
  const run = await ctx.db.get('chatroom_applyToMachineRuns', args.runId);
  if (!run || run.userId !== args.userId) return { outcome: 'not_found' };
  if (isActiveApplyToMachineRunStatus(run.status)) return { outcome: 'still_running' };
  if (run.dismissedAt === undefined) {
    await ctx.db.patch('chatroom_applyToMachineRuns', run._id, { dismissedAt: Date.now() });
  }
  return { outcome: 'dismissed' };
}

// ─── Recovery and retention sweep ────────────────────────────────────────────

// fallow-ignore-next-line complexity
export async function sweepApplyToMachineRuns(
  ctx: MutationCtx,
  now: number
): Promise<ApplyToMachineSweepResult> {
  let restarted = 0;
  let failedJobs = 0;
  let failedRuns = 0;
  let deletedJobs = 0;
  let deletedRuns = 0;
  let hasMore = false;

  for (const status of ['discovering', 'running'] as const) {
    const stalled = await ctx.db
      .query('chatroom_applyToMachineRuns')
      .withIndex('by_status_updatedAt', (q) =>
        q.eq('status', status).lt('updatedAt', now - APPLY_TO_MACHINE_RUN_STALE_AFTER_MS)
      )
      .take(APPLY_TO_MACHINE_SWEEP_BATCH);
    if (stalled.length === APPLY_TO_MACHINE_SWEEP_BATCH) hasMore = true;

    for (const run of stalled) {
      if (run.restartCount < APPLY_TO_MACHINE_MAX_RESTARTS) {
        await ctx.db.patch('chatroom_applyToMachineRuns', run._id, {
          restartCount: run.restartCount + 1,
          updatedAt: now,
        });
        await ctx.scheduler.runAfter(0, internal.applyToMachine.runStep, { runId: run._id });
        restarted += 1;
        continue;
      }

      if (status === 'running') {
        const job = await firstPendingJob(ctx, run._id);
        if (job) {
          await ctx.db.patch('chatroom_applyToMachineJobs', job._id, {
            status: 'done',
            outcome: 'failed',
            reason: APPLY_TO_MACHINE_MESSAGES.targetFailedReason,
            updatedAt: now,
            completedAt: now,
          });
          failedJobs += 1;
          await settlePendingTarget(ctx, run, now, { failedTargets: run.failedTargets + 1 });
          continue;
        }
      }

      await ctx.db.patch('chatroom_applyToMachineRuns', run._id, {
        status: 'failed',
        updatedAt: now,
        completedAt: now,
        expiresAt: now + APPLY_TO_MACHINE_RETENTION_MS,
      });
      failedRuns += 1;
    }
  }

  const expired = await ctx.db
    .query('chatroom_applyToMachineRuns')
    .withIndex('by_expiresAt', (q) => q.gt('expiresAt', 0).lt('expiresAt', now))
    .take(APPLY_TO_MACHINE_SWEEP_BATCH);
  if (expired.length === APPLY_TO_MACHINE_SWEEP_BATCH) hasMore = true;

  for (const run of expired) {
    const jobs = await ctx.db
      .query('chatroom_applyToMachineJobs')
      .withIndex('by_run_createdAt', (q) => q.eq('runId', run._id))
      .take(APPLY_TO_MACHINE_TARGET_DELETE_BATCH);
    for (const job of jobs) {
      await ctx.db.delete('chatroom_applyToMachineJobs', job._id);
    }
    deletedJobs += jobs.length;
    if (jobs.length === APPLY_TO_MACHINE_TARGET_DELETE_BATCH) {
      hasMore = true;
      continue;
    }
    await ctx.db.delete('chatroom_applyToMachineRuns', run._id);
    deletedRuns += 1;
  }

  return { restarted, failedJobs, failedRuns, deletedJobs, deletedRuns, hasMore };
}

// ─── Read views ──────────────────────────────────────────────────────────────

export async function getCurrentApplyToMachineRun(
  ctx: QueryCtx,
  args: { userId: Id<'users'>; chatroomId: Id<'chatroom_rooms'> }
): Promise<ApplyToMachineRunView | null> {
  const run = await ctx.db
    .query('chatroom_applyToMachineRuns')
    .withIndex('by_sourceChatroom_createdAt', (q) => q.eq('sourceChatroomId', args.chatroomId))
    .order('desc')
    .first();
  if (!run || run.userId !== args.userId || run.dismissedAt !== undefined) return null;
  return toApplyToMachineRunView(run);
}

export async function listApplyToMachineTargets(
  ctx: QueryCtx,
  args: {
    userId: Id<'users'>;
    runId: Id<'chatroom_applyToMachineRuns'>;
    paginationOpts: PaginationOptions;
  }
): Promise<PaginationResult<ApplyToMachineJobView>> {
  const run = await ctx.db.get('chatroom_applyToMachineRuns', args.runId);
  if (!run || run.userId !== args.userId) {
    return { page: [], isDone: true, continueCursor: '' };
  }
  const result = await ctx.db
    .query('chatroom_applyToMachineJobs')
    .withIndex('by_run_createdAt', (q) => q.eq('runId', run._id))
    .order('asc')
    .paginate(args.paginationOpts);
  return { ...result, page: result.page.map(toApplyToMachineJobView) };
}
