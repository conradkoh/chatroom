/**
 * Apply to machine — run, lane, and job vocabulary, predicates, and reliability bounds.
 *
 * One run records one machine-wide apply from one source chatroom and workspace.
 * One job row records one target chatroom inside that run. Discovery pages the
 * machine's active workspace rows and inserts one pending job per eligible room,
 * assigned to one of K lane slots modulo K. One lane row records the counters and
 * chain token of one slot; each lane runs its own scheduled mutation chain and
 * executes one job per step. Never store the target list on the run document.
 *
 * The constants below bound one step or one sweep pass. They are work batching
 * values, not rejection limits: no code path rejects a machine or run because
 * it has many chatrooms, roles, workspaces, or target status rows.
 *
 * @see docs/conventions/domain-models.md
 */

import { v, type Infer } from 'convex/values';

// ─── Run and job vocabulary ──────────────────────────────────────────────────

/** Lifecycle of one apply-to-machine run. */
export const applyToMachineRunStatusValidator = v.union(
  v.literal('discovering'),
  v.literal('running'),
  v.literal('complete'),
  v.literal('cancelled'),
  v.literal('stale_source'),
  v.literal('failed')
);

/** TypeScript type of one run status. */
export type ApplyToMachineRunStatus = Infer<typeof applyToMachineRunStatusValidator>;

/** Lifecycle of one lane's worker chain. */
export const applyToMachineLaneStatusValidator = v.union(
  v.literal('active'),
  v.literal('finished')
);

/** TypeScript type of one lane status. */
export type ApplyToMachineLaneStatus = Infer<typeof applyToMachineLaneStatusValidator>;

/** Lifecycle of one target chatroom job. */
export const applyToMachineJobStatusValidator = v.union(v.literal('pending'), v.literal('done'));

/** TypeScript type of one job status. */
export type ApplyToMachineJobStatus = Infer<typeof applyToMachineJobStatusValidator>;

/** Settled outcome of one target chatroom job. */
export const applyToMachineTargetOutcomeValidator = v.union(
  v.literal('team_switched'),
  v.literal('updated'),
  v.literal('restarted'),
  v.literal('saved'),
  v.literal('failed'),
  v.literal('skipped'),
  v.literal('unchanged')
);

/** TypeScript type of one target outcome. */
export type ApplyToMachineTargetOutcome = Infer<typeof applyToMachineTargetOutcomeValidator>;

/** One copied role the target refused, with static backend text. */
export const applyToMachineFailedRoleValidator = v.object({
  role: v.string(),
  reason: v.string(),
});

/** TypeScript type of one failed copied role. */
export type ApplyToMachineFailedRole = Infer<typeof applyToMachineFailedRoleValidator>;

/** Active team assignment captured at discovery for one target chatroom. */
export const applyToMachineAssignmentTokenValidator = v.object({
  teamStructureId: v.string(),
  updatedAt: v.number(),
});

/** Typed reason the source cannot start a run. */
// fallow-ignore-next-line unused-export
export const applyToMachineUnavailableCodeValidator = v.union(
  v.literal('no_team'),
  v.literal('no_workspace'),
  v.literal('machine_not_owned')
);

/** TypeScript type of one unavailable code. */
export type ApplyToMachineUnavailableCode = Infer<typeof applyToMachineUnavailableCodeValidator>;

// ─── Bounded work constants ──────────────────────────────────────────────────

/** Parallel chatroom lanes per run. A concurrency bound, not a rejection limit. */
export const APPLY_TO_MACHINE_WORKER_POOL_SIZE = 8;

/** Workspace rows read by one discovery step. A page size, not a total-work cap. */
export const APPLY_TO_MACHINE_DISCOVERY_PAGE_SIZE = 50;

/** Runs, lanes, and expired-run rows handled by one sweep pass. */
export const APPLY_TO_MACHINE_SWEEP_BATCH = 50;

/** Job rows deleted by one sweep pass, shared across expired runs. */
export const APPLY_TO_MACHINE_TARGET_DELETE_BATCH = 100;

/** An active run or lane with no committed step for this long has a dead scheduler chain. */
export const APPLY_TO_MACHINE_RUN_STALE_AFTER_MS = 2 * 60_000;

/** Consecutive dead-chain restarts before the sweep fails the current lane job or run. */
export const APPLY_TO_MACHINE_MAX_RESTARTS = 3;

/** Terminal runs and their jobs and lanes are deleted this long after completion. */
export const APPLY_TO_MACHINE_RETENTION_MS = 7 * 24 * 60 * 60_000;

// ─── Predicates ──────────────────────────────────────────────────────────────

/** True while the run may still make progress or accept a cancel. */
export function isActiveApplyToMachineRunStatus(status: ApplyToMachineRunStatus): boolean {
  return status === 'discovering' || status === 'running';
}

/** True when one lane finished every assigned job. */
export function isFinishedApplyToMachineLaneStatus(status: ApplyToMachineLaneStatus): boolean {
  return status === 'finished';
}

/** True when the outcome counts toward `changedTargets`. */
export function isChangedApplyToMachineOutcome(outcome: ApplyToMachineTargetOutcome): boolean {
  return (
    outcome === 'team_switched' ||
    outcome === 'updated' ||
    outcome === 'restarted' ||
    outcome === 'saved'
  );
}
