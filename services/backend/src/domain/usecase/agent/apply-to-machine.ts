/**
 * Apply to machine: the source snapshot and one target chatroom execution.
 *
 * Copies the current chatroom's active team structure and its saved per-role
 * harness and model settings to one target chatroom at a time. The run module
 * `apply-to-machine-run.ts` owns discovery, scheduling, counters, recovery, and
 * retention; this module owns the frozen source snapshot and source digest, plus
 * the atomic per-target planning and writes.
 *
 * Every target execution re-derives ownership, target eligibility, the captured
 * workspace and team token, and source settings from the database. A mismatch
 * returns a skipped outcome without writes. Expected per-role failures return
 * `failedRoles` before writes; unexpected throws abort the whole mutation so the
 * caller's job stays pending and Convex rolls every write back.
 */

import {
  collectEntries,
  resolvePresetScope,
  type PresetScope,
  type ScopeResult,
} from './agent-model-presets';
import { buildWorkspaceLabelMap, loadWorkspaceMachines } from './agent-workspace-labels';
import {
  applyAgentConfig,
  blockedRestartReason,
  isTargetRunningFromRows,
  TEAM_STOP_PENDING_MESSAGE,
} from './apply-agent-config';
import { readMachineAvailableHarnesses } from './assert-agent-harness-available';
import { readChatroomStatusRows } from './read-chatroom-status-rows';
import { buildAgentConfigTarget, type AgentConfigTarget } from './resolve-agent-config-target';
import {
  readHarnessModels,
  resolveSavedWorkspaceAgentConfig,
  validateProposedWorkspaceAgentConfig,
  type HarnessAvailability,
  type ProposedWorkspaceConfig,
} from './resolve-workspace-agent-config';
import { saveAgentConfig } from './save-agent-config';
import { findTeamSwitchStop } from './team-switch-stop';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import type { AgentModelPresetEntry } from '../../entities/agent-model-preset';
import type {
  ApplyToMachineFailedRole,
  ApplyToMachineTargetOutcome,
  ApplyToMachineUnavailableCode,
} from '../../entities/apply-to-machine';
import { isMainChatroom } from '../../entities/chatroom';
import { sha256Hex } from '../../entities/sha256';
import { getTeamStructure } from '../../entities/team-presets';
import {
  getActiveTeamStructure,
  toAssignmentToken,
  type AssignmentToken,
} from '../team/active-team-structure';
import { updateTeam } from '../team/update-team';
import { getPrimaryWorkspaceForChatroom } from '../workspace/get-primary-workspace-for-chatroom';

type DbCtx = QueryCtx | MutationCtx;
type StatusRow = Doc<'chatroom_agentRoleStatusReadModel'>;
type LaunchSnapshot = Doc<'chatroom_agentLastSentLaunchRequests'>;
type EffectiveConfig = Extract<ProposedWorkspaceConfig, { usable: true }>['effective'];

// ─── Contracts ───────────────────────────────────────────────────────────────

export interface ApplyToMachineUnavailable {
  code: ApplyToMachineUnavailableCode;
  message: string;
}

/** Static backend messages for the source unavailable outcomes and job notes. */
export const APPLY_TO_MACHINE_MESSAGES = {
  noTeam: 'Select a team in this chatroom first.',
  noWorkspace: 'This chatroom has no active workspace. Open a workspace on the machine first.',
  machineNotOwned: "This workspace's machine is not registered to you.",
  staleTargetReason: 'Changed before it could be updated — skipped.',
  targetFailedReason: 'Could not be applied.',
} as const;

export interface ResolvedApplyToMachineSource {
  scope: PresetScope;
  entries: AgentModelPresetEntry[];
  sourceTeamName: string;
  workspaceLabel: string;
}

export type ResolveApplyToMachineSourceResult =
  | { ok: true; source: ResolvedApplyToMachineSource }
  | { ok: false; unavailable: ApplyToMachineUnavailable };

export interface ExecuteApplyToMachineTargetInput {
  run: Doc<'chatroom_applyToMachineRuns'>;
  job: Doc<'chatroom_applyToMachineJobs'>;
  source: ResolvedApplyToMachineSource;
  requestedBy: Id<'users'>;
  now: number;
}

export interface ExecuteApplyToMachineTargetResult {
  outcome: ApplyToMachineTargetOutcome;
  reason?: string | undefined;
  failedRoles?: ApplyToMachineFailedRole[] | undefined;
}

const CUSTOM_AGENT_REASON = 'This role runs a custom agent and cannot be reconfigured';

// ─── Source snapshot ─────────────────────────────────────────────────────────

function unavailableReason(result: Exclude<ScopeResult, { ok: true }>): ApplyToMachineUnavailable {
  if (result.kind === 'no_team') {
    return { code: 'no_team', message: APPLY_TO_MACHINE_MESSAGES.noTeam };
  }
  if (result.reason.code === 'inactive_workspace') {
    return { code: 'no_workspace', message: APPLY_TO_MACHINE_MESSAGES.noWorkspace };
  }
  return { code: 'machine_not_owned', message: APPLY_TO_MACHINE_MESSAGES.machineNotOwned };
}

export async function resolveApplyToMachineSource(
  ctx: DbCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    workspaceId: Id<'chatroom_workspaces'>;
    requestedBy: Id<'users'>;
  }
): Promise<ResolveApplyToMachineSourceResult> {
  const resolved = await resolvePresetScope(ctx, args);
  if (!resolved.ok) return { ok: false, unavailable: unavailableReason(resolved) };
  const { scope } = resolved;

  const entries = await collectEntries(ctx, scope, args.chatroomId);
  const machines = await loadWorkspaceMachines(ctx, [scope.workspace]);
  const labels = buildWorkspaceLabelMap([scope.workspace], machines);
  const sourceTeamName = getTeamStructure({ teamId: scope.teamId }).teamName;

  return {
    ok: true,
    source: {
      scope,
      entries,
      sourceTeamName,
      workspaceLabel: labels.get(scope.workspace._id) ?? scope.workspace.workingDir,
    },
  };
}

/**
 * Digest of everything the run showed the user about the source.
 * The worker recomputes it before each job; a different digest means the source
 * moved on and the run stops without further writes.
 */
export async function applyToMachineSourceDigest(input: {
  chatroomId: string;
  workspaceId: string;
  machineId: string;
  team: AssignmentToken;
  entries: readonly { role: string; agentHarness: string; model: string }[];
}): Promise<string> {
  const canonical = {
    v: 1,
    chatroomId: input.chatroomId,
    workspaceId: input.workspaceId,
    machineId: input.machineId,
    team: {
      teamStructureId: input.team.teamStructureId,
      updatedAt: input.team.updatedAt,
    },
    entries: input.entries.map((entry) => ({
      role: entry.role,
      agentHarness: entry.agentHarness,
      model: entry.model.trim(),
    })),
  };
  return sha256Hex(JSON.stringify(canonical));
}

// ─── Shared helpers ──────────────────────────────────────────────────────────

function teamDisplayName(room: Doc<'chatroom_rooms'>, teamStructureId: string): string {
  return getTeamStructure({
    teamId: teamStructureId,
    persistedRoles: room.teamRoles ?? null,
    persistedEntryPoint: room.teamEntryPoint ?? null,
  }).teamName;
}

/** The label a target job shows: room name, else team name, else source team name. */
// fallow-ignore-next-line complexity
export function applyToMachineDisplayName(input: {
  room: Doc<'chatroom_rooms'> | null;
  chatroomId: string;
  activeTeamStructureId: string | null | undefined;
  sourceTeamName: string;
}): string {
  if (!input.room) return input.chatroomId;
  const name = input.room.name?.trim();
  if (name) return name;
  if (input.activeTeamStructureId) return teamDisplayName(input.room, input.activeTeamStructureId);
  return input.sourceTeamName.trim() || 'Chatroom';
}

/** A chatroom the caller may target: owned, active, and a main chatroom. */
export function isOwnedActiveMainRoom(
  room: Doc<'chatroom_rooms'>,
  requestedBy: Id<'users'>
): boolean {
  return room.ownerId === requestedBy && room.status === 'active' && isMainChatroom(room);
}

function teamTokenEquals(a: AssignmentToken | null, b: AssignmentToken | null): boolean {
  if (a === null || b === null) return a === b;
  return a.teamStructureId === b.teamStructureId && a.updatedAt === b.updatedAt;
}

interface ValidationContext {
  requestedBy: Id<'users'>;
  machine: Doc<'chatroom_machines'>;
  availability: HarnessAvailability;
  harnessModels: Map<string, string[] | null>;
}

/** One target job's context: the source scope and entries plus a fresh model cache. */
interface ApplyTargetContext extends ValidationContext {
  scope: PresetScope;
  entries: readonly AgentModelPresetEntry[];
}

async function readHarnessModelsOnce(
  ctx: DbCtx,
  machineId: string,
  harness: string,
  cache: Map<string, string[] | null>
): Promise<string[] | null> {
  if (cache.has(harness)) return cache.get(harness) ?? null;
  const models = await readHarnessModels(ctx, machineId, harness);
  cache.set(harness, models);
  return models;
}

async function validateEntry(
  ctx: DbCtx,
  context: ValidationContext,
  target: AgentConfigTarget,
  entry: AgentModelPresetEntry
): Promise<ProposedWorkspaceConfig> {
  const harnessModels = await readHarnessModelsOnce(
    ctx,
    context.machine.machineId,
    entry.agentHarness,
    context.harnessModels
  );
  return validateProposedWorkspaceAgentConfig(ctx, {
    target,
    proposed: { agentHarness: entry.agentHarness, model: entry.model },
    requestedBy: context.requestedBy,
    machine: context.machine,
    availability: context.availability,
    harnessModels,
  });
}

async function buildEntryTarget(
  ctx: DbCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    workspace: Doc<'chatroom_workspaces'>;
    scope: PresetScope;
    role: string;
  }
): Promise<AgentConfigTarget> {
  return buildAgentConfigTarget(ctx, {
    chatroomId: args.chatroomId,
    teamStructureId: args.scope.teamStructureId,
    teamId: args.scope.teamId,
    role: args.role,
    workspace: args.workspace,
  });
}

function isCustomSnapshot(previous: LaunchSnapshot | null): boolean {
  return previous !== null && previous.agentType !== 'remote';
}

function snapshotMatches(previous: LaunchSnapshot | null, entry: AgentModelPresetEntry): boolean {
  return (
    previous !== null &&
    previous.agentHarness === entry.agentHarness &&
    previous.model.trim() === entry.model.trim()
  );
}

/** True when the target's saved snapshot for this entry differs or is unusable. */
async function isEntryChanged(
  ctx: DbCtx,
  input: {
    target: AgentConfigTarget;
    entry: AgentModelPresetEntry;
    context: ValidationContext;
  }
): Promise<boolean> {
  const previous = input.target.previous;
  if (isCustomSnapshot(previous)) return true;
  const saved = await resolveSavedWorkspaceAgentConfig(ctx, {
    target: input.target,
    requestedBy: input.context.requestedBy,
    machine: input.context.machine,
    availability: input.context.availability,
  });
  return !(saved.usable && snapshotMatches(previous, input.entry));
}

// ─── Target planning and apply ───────────────────────────────────────────────

interface PlannedWrite {
  role: string;
  target: AgentConfigTarget;
  effective: EffectiveConfig;
}

interface PlannedTeamSwitch {
  kind: 'team_switch';
  chatroomId: Id<'chatroom_rooms'>;
  workspace: Doc<'chatroom_workspaces'>;
  team: AssignmentToken | null;
  saves: PlannedWrite[];
  failedRoles: ApplyToMachineFailedRole[];
}

type RoleDecision =
  | { role: string; kind: 'unchanged' }
  | { role: string; kind: 'failed'; reason: string }
  | { role: string; kind: 'changed'; target: AgentConfigTarget; effective: EffectiveConfig };

interface PlannedSameTeam {
  kind: 'same_team';
  chatroomId: Id<'chatroom_rooms'>;
  statusRows: readonly StatusRow[];
  writes: PlannedWrite[];
  failedRoles: ApplyToMachineFailedRole[];
}

type EntryEvaluation =
  | { kind: 'failed'; reason: string }
  | {
      kind: 'usable';
      target: AgentConfigTarget;
      proposed: Extract<ProposedWorkspaceConfig, { usable: true }>;
    };

async function evaluateEntry(
  ctx: MutationCtx,
  context: ApplyTargetContext,
  input: {
    chatroomId: Id<'chatroom_rooms'>;
    workspace: Doc<'chatroom_workspaces'>;
    entry: AgentModelPresetEntry;
  }
): Promise<EntryEvaluation> {
  const target = await buildEntryTarget(ctx, {
    chatroomId: input.chatroomId,
    workspace: input.workspace,
    scope: context.scope,
    role: input.entry.role,
  });
  if (isCustomSnapshot(target.previous)) {
    return { kind: 'failed', reason: CUSTOM_AGENT_REASON };
  }
  const proposed = await validateEntry(ctx, context, target, input.entry);
  if (!proposed.usable) return { kind: 'failed', reason: proposed.reason.message };
  return { kind: 'usable', target, proposed };
}

async function planTeamSwitchTarget(
  ctx: MutationCtx,
  input: {
    context: ApplyTargetContext;
    chatroomId: Id<'chatroom_rooms'>;
    workspace: Doc<'chatroom_workspaces'>;
    team: AssignmentToken | null;
  }
): Promise<PlannedTeamSwitch> {
  const { context } = input;
  const saves: PlannedWrite[] = [];
  const failedRoles: ApplyToMachineFailedRole[] = [];
  for (const entry of context.entries) {
    const evaluation = await evaluateEntry(ctx, context, {
      chatroomId: input.chatroomId,
      workspace: input.workspace,
      entry,
    });
    if (evaluation.kind === 'failed') {
      failedRoles.push({ role: entry.role, reason: evaluation.reason });
      continue;
    }
    saves.push({
      role: entry.role,
      target: evaluation.target,
      effective: evaluation.proposed.effective,
    });
  }
  return {
    kind: 'team_switch',
    chatroomId: input.chatroomId,
    workspace: input.workspace,
    team: input.team,
    saves,
    failedRoles,
  };
}

async function decideSameTeamRoles(
  ctx: MutationCtx,
  input: {
    context: ApplyTargetContext;
    chatroomId: Id<'chatroom_rooms'>;
    workspace: Doc<'chatroom_workspaces'>;
  }
): Promise<RoleDecision[]> {
  const { context } = input;
  const decisions: RoleDecision[] = [];
  for (const entry of context.entries) {
    const evaluation = await evaluateEntry(ctx, context, {
      chatroomId: input.chatroomId,
      workspace: input.workspace,
      entry,
    });
    if (evaluation.kind === 'failed') {
      decisions.push({ role: entry.role, kind: 'failed', reason: evaluation.reason });
      continue;
    }
    const unchanged = !(await isEntryChanged(ctx, {
      target: evaluation.target,
      entry,
      context,
    }));
    decisions.push(
      unchanged
        ? { role: entry.role, kind: 'unchanged' }
        : {
            role: entry.role,
            kind: 'changed',
            target: evaluation.target,
            effective: evaluation.proposed.effective,
          }
    );
  }
  return decisions;
}

function blockedSameTeamRestart(
  decision: Extract<RoleDecision, { kind: 'changed' }>,
  statusRows: readonly StatusRow[]
): ApplyToMachineFailedRole | null {
  const previous = decision.target.previous;
  if (!previous || !isTargetRunningFromRows(statusRows, decision.target)) return null;
  const blocked = blockedRestartReason({ stopPending: false, previous });
  return blocked ? { role: decision.role, reason: blocked.message } : null;
}

// fallow-ignore-next-line complexity
function collectSameTeamWrites(
  decisions: readonly RoleDecision[],
  statusRows: readonly StatusRow[]
): { writes: PlannedWrite[]; failedRoles: ApplyToMachineFailedRole[] } {
  const writes: PlannedWrite[] = [];
  const failedRoles: ApplyToMachineFailedRole[] = [];
  for (const decision of decisions) {
    if (decision.kind === 'unchanged') continue;
    if (decision.kind === 'failed') {
      failedRoles.push({ role: decision.role, reason: decision.reason });
      continue;
    }
    const blocked = blockedSameTeamRestart(decision, statusRows);
    if (blocked) {
      failedRoles.push(blocked);
      continue;
    }
    writes.push({
      role: decision.role,
      target: decision.target,
      effective: decision.effective,
    });
  }
  return { writes, failedRoles };
}

// fallow-ignore-next-line complexity
async function planSameTeamTarget(
  ctx: MutationCtx,
  input: {
    context: ApplyTargetContext;
    chatroomId: Id<'chatroom_rooms'>;
    workspace: Doc<'chatroom_workspaces'>;
  }
): Promise<PlannedSameTeam> {
  const decisions = await decideSameTeamRoles(ctx, input);
  const needsStatusRows = decisions.some(
    (decision) => decision.kind === 'changed' && decision.target.previous !== null
  );
  const statusRows = needsStatusRows ? await readChatroomStatusRows(ctx, input.chatroomId) : [];
  const { writes, failedRoles } = collectSameTeamWrites(decisions, statusRows);
  return {
    kind: 'same_team',
    chatroomId: input.chatroomId,
    statusRows,
    writes,
    failedRoles,
  };
}

function withFailedRoles(
  base: ExecuteApplyToMachineTargetResult,
  failedRoles: readonly ApplyToMachineFailedRole[]
): ExecuteApplyToMachineTargetResult {
  return failedRoles.length === 0 ? base : { ...base, failedRoles: [...failedRoles] };
}

function sameTeamOutcome(input: {
  restarted: boolean;
  saved: boolean;
  failed: boolean;
}): ApplyToMachineTargetOutcome {
  if (input.restarted) return 'restarted';
  if (input.saved) return 'updated';
  return input.failed ? 'failed' : 'unchanged';
}

async function applyTeamSwitchTarget(
  ctx: MutationCtx,
  plan: PlannedTeamSwitch,
  context: ApplyTargetContext
): Promise<ExecuteApplyToMachineTargetResult> {
  const switched = await updateTeam(ctx, {
    chatroomId: plan.chatroomId,
    userId: context.requestedBy,
    teamStructureId: context.scope.teamStructureId,
    confirmation: 'confirmed',
    expectedTeam: plan.team,
  });
  if (switched.outcome !== 'switched') {
    return { outcome: 'skipped', reason: APPLY_TO_MACHINE_MESSAGES.staleTargetReason };
  }
  for (const save of plan.saves) {
    await saveAgentConfig(ctx, {
      chatroomId: plan.chatroomId,
      workspaceId: plan.workspace._id,
      role: save.target.role,
      machineId: context.machine.machineId,
      agentHarness: save.effective.agentHarness,
      model: save.effective.model,
      workingDir: plan.workspace.workingDir,
      requestedBy: context.requestedBy,
      target: save.target,
    });
  }
  return withFailedRoles({ outcome: 'team_switched' }, plan.failedRoles);
}

async function applySameTeamTarget(
  ctx: MutationCtx,
  plan: PlannedSameTeam,
  context: ApplyTargetContext
): Promise<ExecuteApplyToMachineTargetResult> {
  let restarted = false;
  let saved = false;
  for (const write of plan.writes) {
    const applied = await applyAgentConfig(ctx, {
      target: write.target,
      chatroomId: plan.chatroomId,
      agentHarness: write.effective.agentHarness,
      model: write.effective.model,
      requestedBy: context.requestedBy,
      machine: context.machine,
      plan: { machine: context.machine, effective: write.effective },
      statusRows: plan.statusRows,
    });
    if (applied.outcome === 'restarted') restarted = true;
    if (applied.outcome === 'saved') saved = true;
  }
  return withFailedRoles(
    {
      outcome: sameTeamOutcome({
        restarted,
        saved,
        failed: plan.failedRoles.length > 0,
      }),
    },
    plan.failedRoles
  );
}

// fallow-ignore-next-line complexity
export async function executeApplyToMachineTarget(
  ctx: MutationCtx,
  input: ExecuteApplyToMachineTargetInput
): Promise<ExecuteApplyToMachineTargetResult> {
  const { job, run, requestedBy, source } = input;
  const room = await ctx.db.get('chatroom_rooms', job.chatroomId);
  if (!room || !isOwnedActiveMainRoom(room, requestedBy)) {
    return { outcome: 'skipped', reason: APPLY_TO_MACHINE_MESSAGES.staleTargetReason };
  }
  const activeTeam = await getActiveTeamStructure(ctx, job.chatroomId);
  const currentTeam = toAssignmentToken(activeTeam);
  if (!teamTokenEquals(currentTeam, job.team)) {
    return { outcome: 'skipped', reason: APPLY_TO_MACHINE_MESSAGES.staleTargetReason };
  }
  const workspace = await getPrimaryWorkspaceForChatroom(ctx, job.chatroomId);
  if (!workspace || workspace._id !== job.workspaceId || workspace.machineId !== run.machineId) {
    return { outcome: 'skipped', reason: APPLY_TO_MACHINE_MESSAGES.staleTargetReason };
  }
  if (await findTeamSwitchStop(ctx, { chatroomId: job.chatroomId })) {
    return { outcome: 'skipped', reason: TEAM_STOP_PENDING_MESSAGE };
  }

  const context: ApplyTargetContext = {
    requestedBy,
    scope: source.scope,
    entries: source.entries,
    machine: source.scope.machine,
    availability: {
      harnesses: await readMachineAvailableHarnesses(ctx, source.scope.machine.machineId),
    },
    harnessModels: new Map(),
  };

  if (currentTeam?.teamStructureId !== source.scope.teamStructureId) {
    const plan = await planTeamSwitchTarget(ctx, {
      context,
      chatroomId: job.chatroomId,
      workspace,
      team: job.team,
    });
    return applyTeamSwitchTarget(ctx, plan, context);
  }
  const plan = await planSameTeamTarget(ctx, {
    context,
    chatroomId: job.chatroomId,
    workspace,
  });
  return applySameTeamTarget(ctx, plan, context);
}
