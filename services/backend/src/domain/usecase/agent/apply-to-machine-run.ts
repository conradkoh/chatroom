/**
 * Apply to machine run lifecycle: start, discovery, lane workers, settlement,
 * cancel, dismiss, sweep, and read views.
 *
 * One run is one machine-wide apply from one source chatroom. `start` inserts
 * the run in `discovering` and schedules the first discovery step. Discovery
 * pages workspace rows into one pending job per eligible chatroom and assigns
 * each job to a lane slot modulo `APPLY_TO_MACHINE_WORKER_POOL_SIZE`. On the
 * final page it starts one scheduled lane chain per non-empty slot.
 *
 * Each lane step executes one pending job of its slot. It commits the target
 * writes, the job outcome, the lane counter increments, and the next chain
 * token in one transaction, so a failed target rolls back and stays pending for
 * the sweep to retry. Lane workers never write the run document on normal job
 * completion. The last job in a lane marks the lane `finished` and schedules
 * `settleRun`, which completes the run only when every lane is finished and the
 * processed total equals `totalTargets`.
 *
 * The sweep restarts dead discovery and lane chains, fails a persistently stuck
 * lane job or discovering run after bounded restarts, completes settled running
 * runs, retires lanes of terminal runs, and deletes expired terminal runs with
 * their jobs and lanes in batches. Lanes of a discovering run stay active so
 * discovery can start them. It is registered in `convex/crons.ts` every minute.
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
  APPLY_TO_MACHINE_WORKER_POOL_SIZE,
  isActiveApplyToMachineRunStatus,
  isChangedApplyToMachineOutcome,
  isFinishedApplyToMachineLaneStatus,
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
  restartedRuns: number;
  restartedLanes: number;
  failedJobs: number;
  failedRuns: number;
  deletedJobs: number;
  deletedLanes: number;
  deletedRuns: number;
  hasMore: boolean;
}

// ─── View mapping ────────────────────────────────────────────────────────────

function sumLaneCounters(lanes: readonly Doc<'chatroom_applyToMachineRunLanes'>[]) {
  let processed = 0;
  let changed = 0;
  let unchanged = 0;
  let skipped = 0;
  let failed = 0;
  for (const lane of lanes) {
    processed += lane.processedTargets;
    changed += lane.changedTargets;
    unchanged += lane.unchangedTargets;
    skipped += lane.skippedTargets;
    failed += lane.failedTargets;
  }
  return { processed, changed, unchanged, skipped, failed };
}

/** True when every lane finished and the processed total matches the run target total. */
function isApplyToMachineRunSettled(
  run: Doc<'chatroom_applyToMachineRuns'>,
  lanes: readonly Doc<'chatroom_applyToMachineRunLanes'>[]
): boolean {
  return (
    lanes.length > 0 &&
    lanes.every((lane) => isFinishedApplyToMachineLaneStatus(lane.status)) &&
    sumLaneCounters(lanes).processed === run.totalTargets
  );
}

function toApplyToMachineRunView(
  run: Doc<'chatroom_applyToMachineRuns'>,
  lanes: readonly Doc<'chatroom_applyToMachineRunLanes'>[]
): ApplyToMachineRunView {
  const sums = sumLaneCounters(lanes);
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
      pending: Math.max(0, run.totalTargets - sums.processed),
      changed: sums.changed,
      unchanged: sums.unchanged,
      skipped: sums.skipped,
      failed: sums.failed,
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
    restartCount: 0,
    createdAt: now,
    updatedAt: now,
  });
  await ctx.scheduler.runAfter(0, internal.applyToMachine.discoverStep, { runId });
  return { outcome: 'started', runId };
}

// ─── Discovery step ──────────────────────────────────────────────────────────

function lanesForRun(ctx: MutationCtx, runId: Id<'chatroom_applyToMachineRuns'>) {
  return ctx.db
    .query('chatroom_applyToMachineRunLanes')
    .withIndex('by_run_slot', (q) => q.eq('runId', runId))
    .collect();
}

function laneForSlot(ctx: MutationCtx, runId: Id<'chatroom_applyToMachineRuns'>, slot: number) {
  return ctx.db
    .query('chatroom_applyToMachineRunLanes')
    .withIndex('by_run_slot', (q) => q.eq('runId', runId).eq('slot', slot))
    .first();
}

/** Increments the lane total for each touched slot, inserting a lane on first use. */
async function applyLaneIncrements(
  ctx: MutationCtx,
  runId: Id<'chatroom_applyToMachineRuns'>,
  increments: ReadonlyMap<number, number>,
  now: number
): Promise<void> {
  const existing = await lanesForRun(ctx, runId);
  const bySlot = new Map(existing.map((lane) => [lane.slot, lane]));
  for (const [slot, increment] of increments) {
    const lane = bySlot.get(slot);
    if (lane) {
      await ctx.db.patch('chatroom_applyToMachineRunLanes', lane._id, {
        totalTargets: lane.totalTargets + increment,
        updatedAt: now,
      });
      continue;
    }
    await ctx.db.insert('chatroom_applyToMachineRunLanes', {
      runId,
      slot,
      status: 'active',
      totalTargets: increment,
      processedTargets: 0,
      changedTargets: 0,
      unchangedTargets: 0,
      skippedTargets: 0,
      failedTargets: 0,
      restartCount: 0,
      chainToken: 0,
      createdAt: now,
      updatedAt: now,
    });
  }
}

/** One discovery page: insert one pending job per eligible chatroom and one lane per slot. */
// fallow-ignore-next-line complexity
export async function discoverApplyToMachineStep(
  ctx: MutationCtx,
  args: { runId: Id<'chatroom_applyToMachineRuns'> }
): Promise<void> {
  const run = await ctx.db.get('chatroom_applyToMachineRuns', args.runId);
  if (!run || run.status !== 'discovering') return;
  const now = Date.now();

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
  const laneIncrements = new Map<number, number>();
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
    const slot = (run.totalTargets + inserted) % APPLY_TO_MACHINE_WORKER_POOL_SIZE;
    await ctx.db.insert('chatroom_applyToMachineJobs', {
      runId: run._id,
      slot,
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
    laneIncrements.set(slot, (laneIncrements.get(slot) ?? 0) + 1);
    inserted += 1;
  }

  await applyLaneIncrements(ctx, run._id, laneIncrements, now);
  const totalTargets = run.totalTargets + inserted;

  if (!page.isDone) {
    await ctx.db.patch('chatroom_applyToMachineRuns', run._id, {
      discoveryCursor: page.continueCursor,
      totalTargets,
      restartCount: 0,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.applyToMachine.discoverStep, { runId: run._id });
    return;
  }

  if (totalTargets === 0) {
    await ctx.db.patch('chatroom_applyToMachineRuns', run._id, {
      discoveryCursor: undefined,
      totalTargets,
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
    status: 'running',
    restartCount: 0,
    updatedAt: now,
  });
  const lanes = await lanesForRun(ctx, run._id);
  for (const lane of lanes) {
    if (lane.totalTargets === 0) continue;
    await ctx.scheduler.runAfter(0, internal.applyToMachine.runLaneStep, {
      runId: run._id,
      slot: lane.slot,
      token: lane.chainToken,
    });
  }
}

// ─── Lane worker ─────────────────────────────────────────────────────────────

function firstPendingLaneJob(
  ctx: MutationCtx,
  runId: Id<'chatroom_applyToMachineRuns'>,
  slot: number
) {
  return ctx.db
    .query('chatroom_applyToMachineJobs')
    .withIndex('by_run_slot_status_createdAt', (q) =>
      q.eq('runId', runId).eq('slot', slot).eq('status', 'pending')
    )
    .order('asc')
    .first();
}

type LaneCounterPatch = {
  changedTargets?: number;
  unchangedTargets?: number;
  skippedTargets?: number;
  failedTargets?: number;
};

function laneOutcomeCounterPatch(
  lane: Doc<'chatroom_applyToMachineRunLanes'>,
  outcome: ApplyToMachineTargetOutcome
): LaneCounterPatch {
  if (isChangedApplyToMachineOutcome(outcome)) {
    return { changedTargets: lane.changedTargets + 1 };
  }
  if (outcome === 'unchanged') return { unchangedTargets: lane.unchangedTargets + 1 };
  if (outcome === 'skipped') return { skippedTargets: lane.skippedTargets + 1 };
  return { failedTargets: lane.failedTargets + 1 };
}

/** One lane step: execute the first pending job of the lane and advance the chain token. */
// fallow-ignore-next-line complexity
export async function runApplyToMachineLaneStep(
  ctx: MutationCtx,
  args: { runId: Id<'chatroom_applyToMachineRuns'>; slot: number; token: number }
): Promise<void> {
  const run = await ctx.db.get('chatroom_applyToMachineRuns', args.runId);
  if (!run || run.status !== 'running') return;
  const lane = await laneForSlot(ctx, run._id, args.slot);
  if (!lane || lane.status !== 'active' || lane.chainToken !== args.token) return;
  const now = Date.now();
  const nextToken = args.token + 1;
  const job = await firstPendingLaneJob(ctx, run._id, args.slot);

  if (!job) {
    if (lane.processedTargets >= lane.totalTargets) {
      await ctx.db.patch('chatroom_applyToMachineRunLanes', lane._id, {
        status: 'finished',
        finishedAt: now,
        chainToken: nextToken,
        restartCount: 0,
        updatedAt: now,
      });
      await ctx.scheduler.runAfter(0, internal.applyToMachine.settleRun, { runId: run._id });
      return;
    }
    await ctx.db.patch('chatroom_applyToMachineRuns', run._id, {
      status: 'failed',
      restartCount: 0,
      updatedAt: now,
      completedAt: now,
      expiresAt: now + APPLY_TO_MACHINE_RETENTION_MS,
    });
    return;
  }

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

  const processedTargets = lane.processedTargets + 1;
  const last = processedTargets >= lane.totalTargets;
  await ctx.db.patch('chatroom_applyToMachineRunLanes', lane._id, {
    processedTargets,
    ...laneOutcomeCounterPatch(lane, result.outcome),
    status: last ? 'finished' : 'active',
    ...(last ? { finishedAt: now } : {}),
    chainToken: nextToken,
    restartCount: 0,
    updatedAt: now,
  });
  if (last) {
    await ctx.scheduler.runAfter(0, internal.applyToMachine.settleRun, { runId: run._id });
    return;
  }
  await ctx.scheduler.runAfter(0, internal.applyToMachine.runLaneStep, {
    runId: run._id,
    slot: args.slot,
    token: nextToken,
  });
}

/** Completion barrier: complete the run only when every lane is finished with matching totals. */
export async function settleApplyToMachineRun(
  ctx: MutationCtx,
  args: { runId: Id<'chatroom_applyToMachineRuns'> }
): Promise<void> {
  const run = await ctx.db.get('chatroom_applyToMachineRuns', args.runId);
  if (!run || run.status !== 'running') return;
  const lanes = await lanesForRun(ctx, run._id);
  if (!isApplyToMachineRunSettled(run, lanes)) return;
  const now = Date.now();
  await ctx.db.patch('chatroom_applyToMachineRuns', run._id, {
    status: 'complete',
    restartCount: 0,
    updatedAt: now,
    completedAt: now,
    expiresAt: now + APPLY_TO_MACHINE_RETENTION_MS,
  });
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

/**
 * Restarts a stale active lane below the restart cap, or fails its head pending
 * job at the cap and resumes the lane. Retires lanes of terminal runs.
 */
// fallow-ignore-next-line complexity
async function recoverStaleLane(
  ctx: MutationCtx,
  lane: Doc<'chatroom_applyToMachineRunLanes'>,
  run: Doc<'chatroom_applyToMachineRuns'>,
  now: number,
  counters: { restartedLanes: number; failedJobs: number; failedRuns: number }
): Promise<void> {
  if (lane.restartCount < APPLY_TO_MACHINE_MAX_RESTARTS) {
    const nextToken = lane.chainToken + 1;
    await ctx.db.patch('chatroom_applyToMachineRunLanes', lane._id, {
      restartCount: lane.restartCount + 1,
      chainToken: nextToken,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.applyToMachine.runLaneStep, {
      runId: run._id,
      slot: lane.slot,
      token: nextToken,
    });
    counters.restartedLanes += 1;
    return;
  }

  const job = await firstPendingLaneJob(ctx, run._id, lane.slot);
  if (job) {
    await ctx.db.patch('chatroom_applyToMachineJobs', job._id, {
      status: 'done',
      outcome: 'failed',
      reason: APPLY_TO_MACHINE_MESSAGES.targetFailedReason,
      updatedAt: now,
      completedAt: now,
    });
    counters.failedJobs += 1;
    const processedTargets = lane.processedTargets + 1;
    const last = processedTargets >= lane.totalTargets;
    const nextToken = lane.chainToken + 1;
    await ctx.db.patch('chatroom_applyToMachineRunLanes', lane._id, {
      processedTargets,
      failedTargets: lane.failedTargets + 1,
      status: last ? 'finished' : 'active',
      ...(last ? { finishedAt: now } : {}),
      restartCount: 0,
      chainToken: nextToken,
      updatedAt: now,
    });
    if (last) {
      await ctx.scheduler.runAfter(0, internal.applyToMachine.settleRun, { runId: run._id });
      return;
    }
    await ctx.scheduler.runAfter(0, internal.applyToMachine.runLaneStep, {
      runId: run._id,
      slot: lane.slot,
      token: nextToken,
    });
    return;
  }

  if (lane.processedTargets >= lane.totalTargets) {
    const nextToken = lane.chainToken + 1;
    await ctx.db.patch('chatroom_applyToMachineRunLanes', lane._id, {
      status: 'finished',
      finishedAt: now,
      restartCount: 0,
      chainToken: nextToken,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.applyToMachine.settleRun, { runId: run._id });
    return;
  }

  await ctx.db.patch('chatroom_applyToMachineRuns', run._id, {
    status: 'failed',
    restartCount: 0,
    updatedAt: now,
    completedAt: now,
    expiresAt: now + APPLY_TO_MACHINE_RETENTION_MS,
  });
  counters.failedRuns += 1;
}

// fallow-ignore-next-line complexity
export async function sweepApplyToMachineRuns(
  ctx: MutationCtx,
  now: number
): Promise<ApplyToMachineSweepResult> {
  const staleCutoff = now - APPLY_TO_MACHINE_RUN_STALE_AFTER_MS;
  const counters = { restartedRuns: 0, restartedLanes: 0, failedJobs: 0, failedRuns: 0 };
  let deletedJobs = 0;
  let deletedLanes = 0;
  let deletedRuns = 0;
  let hasMore = false;

  // Pass 1: restart or fail stale discovering runs.
  const staleDiscovering = await ctx.db
    .query('chatroom_applyToMachineRuns')
    .withIndex('by_status_updatedAt', (q) =>
      q.eq('status', 'discovering').lt('updatedAt', staleCutoff)
    )
    .take(APPLY_TO_MACHINE_SWEEP_BATCH);
  if (staleDiscovering.length === APPLY_TO_MACHINE_SWEEP_BATCH) hasMore = true;
  for (const run of staleDiscovering) {
    if (run.restartCount < APPLY_TO_MACHINE_MAX_RESTARTS) {
      await ctx.db.patch('chatroom_applyToMachineRuns', run._id, {
        restartCount: run.restartCount + 1,
        updatedAt: now,
      });
      await ctx.scheduler.runAfter(0, internal.applyToMachine.discoverStep, { runId: run._id });
      counters.restartedRuns += 1;
      continue;
    }
    await ctx.db.patch('chatroom_applyToMachineRuns', run._id, {
      status: 'failed',
      restartCount: 0,
      updatedAt: now,
      completedAt: now,
      expiresAt: now + APPLY_TO_MACHINE_RETENTION_MS,
    });
    counters.failedRuns += 1;
  }

  // Pass 2: restart or fail stale active lanes, and retire lanes of terminal runs.
  // Discovery keeps its lanes active so it can schedule them on the final page.
  const staleLanes = await ctx.db
    .query('chatroom_applyToMachineRunLanes')
    .withIndex('by_status_updatedAt', (q) => q.eq('status', 'active').lt('updatedAt', staleCutoff))
    .take(APPLY_TO_MACHINE_SWEEP_BATCH);
  if (staleLanes.length === APPLY_TO_MACHINE_SWEEP_BATCH) hasMore = true;
  for (const lane of staleLanes) {
    const run = await ctx.db.get('chatroom_applyToMachineRuns', lane.runId);
    if (run?.status === 'discovering') {
      await ctx.db.patch('chatroom_applyToMachineRunLanes', lane._id, { updatedAt: now });
      continue;
    }
    if (!run || run.status !== 'running') {
      await ctx.db.patch('chatroom_applyToMachineRunLanes', lane._id, {
        status: 'finished',
        updatedAt: now,
      });
      continue;
    }
    await recoverStaleLane(ctx, lane, run, now, counters);
  }

  // Pass 3: complete running runs whose lanes finished but lost the settleRun call.
  // Skipped active runs make no write, so this pass never sets hasMore.
  const staleRunning = await ctx.db
    .query('chatroom_applyToMachineRuns')
    .withIndex('by_status_updatedAt', (q) => q.eq('status', 'running').lt('updatedAt', staleCutoff))
    .take(APPLY_TO_MACHINE_SWEEP_BATCH);
  for (const run of staleRunning) {
    const lanes = await lanesForRun(ctx, run._id);
    if (!isApplyToMachineRunSettled(run, lanes)) continue;
    await ctx.db.patch('chatroom_applyToMachineRuns', run._id, {
      status: 'complete',
      restartCount: 0,
      updatedAt: now,
      completedAt: now,
      expiresAt: now + APPLY_TO_MACHINE_RETENTION_MS,
    });
  }

  // Pass 4: delete expired runs with their jobs and lanes in bounded batches.
  const expired = await ctx.db
    .query('chatroom_applyToMachineRuns')
    .withIndex('by_expiresAt', (q) => q.gt('expiresAt', 0).lt('expiresAt', now))
    .take(APPLY_TO_MACHINE_SWEEP_BATCH);
  if (expired.length === APPLY_TO_MACHINE_SWEEP_BATCH) hasMore = true;
  let remainingJobDeletes = APPLY_TO_MACHINE_TARGET_DELETE_BATCH;
  for (const run of expired) {
    if (remainingJobDeletes <= 0) {
      hasMore = true;
      break;
    }
    const takeLimit = Math.min(remainingJobDeletes, APPLY_TO_MACHINE_TARGET_DELETE_BATCH);
    const jobs = await ctx.db
      .query('chatroom_applyToMachineJobs')
      .withIndex('by_run_createdAt', (q) => q.eq('runId', run._id))
      .take(takeLimit);
    for (const job of jobs) {
      await ctx.db.delete('chatroom_applyToMachineJobs', job._id);
    }
    deletedJobs += jobs.length;
    remainingJobDeletes -= jobs.length;
    if (jobs.length === takeLimit) {
      hasMore = true;
      break;
    }
    const lanes = await lanesForRun(ctx, run._id);
    for (const lane of lanes) {
      await ctx.db.delete('chatroom_applyToMachineRunLanes', lane._id);
    }
    deletedLanes += lanes.length;
    await ctx.db.delete('chatroom_applyToMachineRuns', run._id);
    deletedRuns += 1;
  }

  return {
    restartedRuns: counters.restartedRuns,
    restartedLanes: counters.restartedLanes,
    failedJobs: counters.failedJobs,
    failedRuns: counters.failedRuns,
    deletedJobs,
    deletedLanes,
    deletedRuns,
    hasMore,
  };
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
  const lanes = await ctx.db
    .query('chatroom_applyToMachineRunLanes')
    .withIndex('by_run_slot', (q) => q.eq('runId', run._id))
    .collect();
  return toApplyToMachineRunView(run, lanes);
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
