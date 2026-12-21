/**
 * Apply to machine: the reviewed plan and the confirming multi-chatroom apply.
 *
 * Copies the current chatroom's active team structure and its saved per-role
 * harness and model settings to every other active main chatroom whose active
 * workspace is on the same machine. The plan and the apply both re-derive
 * ownership, target eligibility and source settings from the database; the
 * opaque review token only detects a stale source or a stale target.
 *
 * The plan reads bounded role-status rows for `team_switch` and `update`
 * targets because the confirmation dialog shows backend-owned running counts.
 * `read-chatroom-status-rows.ts` notes that preview queries avoid that reader;
 * this plan deliberately opts in for those targets only, under one shared
 * 512-row budget, so a heartbeat on a target invalidates the plan subscription.
 */

import { ConvexError } from 'convex/values';

import {
  collectEntries,
  resolvePresetScope,
  type PresetScope,
  type ScopeResult,
} from './agent-model-presets';
import {
  APPLY_TO_MACHINE_BUDGET,
  assertPairBudget,
  operationLimitError,
} from './agent-operation-limits';
import { buildWorkspaceLabelMap, loadWorkspaceMachines } from './agent-workspace-labels';
import {
  applyAgentConfig,
  blockedRestartReason,
  isTargetRunningFromRows,
  TEAM_STOP_PENDING_MESSAGE,
} from './apply-agent-config';
import { readMachineAvailableHarnesses } from './assert-agent-harness-available';
import { liveSwitchSlotKeys } from './request-chatroom-workspace-agent-stop';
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
import { BACKEND_ERROR_CODES, type BackendError } from '../../../../config/errorCodes';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import type { AgentModelPresetEntry } from '../../entities/agent-model-preset';
import { isMainChatroom } from '../../entities/chatroom';
import { sha256Hex } from '../../entities/sha256';
import { getTeamStructure } from '../../entities/team-presets';
import { sortByLastActivity } from '../chatroom/list-owned-chatrooms';
import {
  getActiveTeamStructure,
  toAssignmentToken,
  type AssignmentToken,
} from '../team/active-team-structure';
import { updateTeam } from '../team/update-team';
import { getPrimaryWorkspaceForChatroom } from '../workspace/get-primary-workspace-for-chatroom';
import { listActiveWorkspaces } from '../workspace/list-active-workspaces';

type DbCtx = QueryCtx | MutationCtx;
type StatusRow = Doc<'chatroom_agentRoleStatusReadModel'>;
type LaunchSnapshot = Doc<'chatroom_agentLastSentLaunchRequests'>;
type EffectiveConfig = Extract<ProposedWorkspaceConfig, { usable: true }>['effective'];

// ─── Contracts ───────────────────────────────────────────────────────────────

export type ApplyToMachineUnavailableCode = 'no_team' | 'no_workspace' | 'machine_not_owned';

export type ApplyToMachinePlanTargetKind = 'team_switch' | 'update' | 'unchanged' | 'skipped';

export type ApplyToMachineTargetOutcome =
  'team_switched' | 'updated' | 'restarted' | 'saved' | 'failed' | 'skipped' | 'unchanged';

export interface ApplyToMachinePlanTarget {
  chatroomId: Id<'chatroom_rooms'>;
  displayName: string;
  kind: ApplyToMachinePlanTargetKind;
  reason?: string | undefined;
}

export interface ApplyToMachinePlanCounts {
  teamSwitched: number;
  agentSettingsUpdated: number;
  alreadyMatching: number;
  skipped: number;
  runningAgentsToStop: number;
  runningAgentsToRestart: number;
}

export interface ApplyToMachinePlan {
  source: {
    teamStructureId: string;
    teamName: string;
    workspaceLabel: string;
    hasSavedSettings: boolean;
  };
  targets: ApplyToMachinePlanTarget[];
  counts: ApplyToMachinePlanCounts;
  token: string;
  unavailable: { code: ApplyToMachineUnavailableCode; message: string } | null;
}

export interface ApplyToMachineTargetResult {
  chatroomId: Id<'chatroom_rooms'>;
  displayName: string;
  outcome: ApplyToMachineTargetOutcome;
  reason?: string | undefined;
  failedRoles?: { role: string; reason: string }[] | undefined;
}

export type ApplyToMachineResult =
  { outcome: 'complete'; targets: ApplyToMachineTargetResult[] } | { outcome: 'stale_source' };

// fallow-ignore-next-line unused-export
export const APPLY_TO_MACHINE_MESSAGES = {
  noTeam: 'Select a team in this chatroom first.',
  noWorkspace: 'This chatroom has no active workspace. Open a workspace on the machine first.',
  machineNotOwned: "This workspace's machine is not registered to you.",
  staleTargetReason: 'Changed while you were reviewing — skipped.',
} as const;

export interface ApplyToMachineReviewTarget {
  chatroomId: string;
  workspaceId: string;
  team: { teamStructureId: string; updatedAt: number } | null;
}

export interface ApplyToMachineReviewPayload {
  v: 1;
  source: string;
  targets: ApplyToMachineReviewTarget[];
}

const CUSTOM_AGENT_REASON = 'This role runs a custom agent and cannot be reconfigured';
const HEX_SHA256 = /^[0-9a-f]{64}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

// ─── Token codec and source digest ───────────────────────────────────────────

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(token: string): string | null {
  if (!BASE64URL.test(token) || token.length % 4 === 1) return null;
  const padded =
    token.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (token.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** `null` for a valid null team token, `undefined` when the shape is invalid. */
// fallow-ignore-next-line complexity
function parseTeamToken(value: unknown): AssignmentToken | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const { teamStructureId, updatedAt } = value;
  if (typeof teamStructureId !== 'string') return undefined;
  if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt)) return undefined;
  return { teamStructureId, updatedAt };
}

// fallow-ignore-next-line complexity
function parseReviewTarget(value: unknown): ApplyToMachineReviewTarget | null {
  if (!isRecord(value)) return null;
  const { chatroomId, workspaceId, team } = value;
  if (!nonEmptyString(chatroomId) || !nonEmptyString(workspaceId)) return null;
  const parsedTeam = parseTeamToken(team);
  return parsedTeam === undefined ? null : { chatroomId, workspaceId, team: parsedTeam };
}

function parseReviewPayloadJson(token: string): Record<string, unknown> | null {
  const json = fromBase64Url(token);
  if (json === null) return null;
  try {
    const value: unknown = JSON.parse(json);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

// fallow-ignore-next-line complexity
function parseReviewTargets(value: readonly unknown[]): ApplyToMachineReviewTarget[] | null {
  const targets: ApplyToMachineReviewTarget[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    const target = parseReviewTarget(raw);
    if (!target || seen.has(target.chatroomId)) return null;
    seen.add(target.chatroomId);
    targets.push(target);
  }
  return targets;
}

/** Decodes the token shape without the target-count cap; the apply reports that cap. */
// fallow-ignore-next-line complexity
function parseApplyToMachineToken(token: string): ApplyToMachineReviewPayload | null {
  const value = parseReviewPayloadJson(token);
  if (!value || value.v !== 1) return null;
  if (typeof value.source !== 'string' || !HEX_SHA256.test(value.source)) return null;
  if (!Array.isArray(value.targets)) return null;
  const targets = parseReviewTargets(value.targets);
  if (!targets) return null;
  return { v: 1, source: value.source, targets };
}

// fallow-ignore-next-line unused-export
export function encodeApplyToMachineToken(payload: ApplyToMachineReviewPayload): string {
  return toBase64Url(JSON.stringify(payload));
}

// fallow-ignore-next-line unused-export
export function decodeApplyToMachineToken(token: string): ApplyToMachineReviewPayload | null {
  const payload = parseApplyToMachineToken(token);
  if (!payload) return null;
  if (payload.targets.length > APPLY_TO_MACHINE_BUDGET.targets) return null;
  return payload;
}

// fallow-ignore-next-line unused-export
export async function applyToMachineSourceDigest(input: {
  chatroomId: string;
  workspaceId: string;
  machineId: string;
  team: { teamStructureId: string; updatedAt: number };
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

function emptyCounts(): ApplyToMachinePlanCounts {
  return {
    teamSwitched: 0,
    agentSettingsUpdated: 0,
    alreadyMatching: 0,
    skipped: 0,
    runningAgentsToStop: 0,
    runningAgentsToRestart: 0,
  };
}

function addCounts(total: ApplyToMachinePlanCounts, delta: ApplyToMachinePlanCounts): void {
  total.teamSwitched += delta.teamSwitched;
  total.agentSettingsUpdated += delta.agentSettingsUpdated;
  total.alreadyMatching += delta.alreadyMatching;
  total.skipped += delta.skipped;
  total.runningAgentsToStop += delta.runningAgentsToStop;
  total.runningAgentsToRestart += delta.runningAgentsToRestart;
}

function unavailableReason(result: Exclude<ScopeResult, { ok: true }>): {
  code: ApplyToMachineUnavailableCode;
  message: string;
} {
  if (result.kind === 'no_team') {
    return { code: 'no_team', message: APPLY_TO_MACHINE_MESSAGES.noTeam };
  }
  if (result.reason.code === 'inactive_workspace') {
    return { code: 'no_workspace', message: APPLY_TO_MACHINE_MESSAGES.noWorkspace };
  }
  return { code: 'machine_not_owned', message: APPLY_TO_MACHINE_MESSAGES.machineNotOwned };
}

function unavailablePlan(unavailable: {
  code: ApplyToMachineUnavailableCode;
  message: string;
}): ApplyToMachinePlan {
  return {
    source: { teamStructureId: '', teamName: '', workspaceLabel: '', hasSavedSettings: false },
    targets: [],
    counts: emptyCounts(),
    token: '',
    unavailable,
  };
}

function teamDisplayName(room: Doc<'chatroom_rooms'>, teamStructureId: string): string {
  return getTeamStructure({
    teamId: teamStructureId,
    persistedRoles: room.teamRoles ?? null,
    persistedEntryPoint: room.teamEntryPoint ?? null,
  }).teamName;
}

// fallow-ignore-next-line complexity
function displayNameFor(input: {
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

function teamTokenEquals(a: AssignmentToken | null, b: AssignmentToken | null): boolean {
  if (a === null || b === null) return a === b;
  return a.teamStructureId === b.teamStructureId && a.updatedAt === b.updatedAt;
}

function invalidReviewToken(): ConvexError<BackendError> {
  return new ConvexError<BackendError>({
    code: BACKEND_ERROR_CODES.VALIDATION_ERROR,
    message: 'The review token is invalid. Reload the plan and try again.',
  });
}

/** Shared status-row allowance across every target of one plan or apply. */
interface StatusRowBudget {
  remaining: number;
}

async function readTargetStatusRows(
  ctx: DbCtx,
  chatroomId: Id<'chatroom_rooms'>,
  budget: StatusRowBudget
): Promise<StatusRow[]> {
  const rows = await ctx.db
    .query('chatroom_agentRoleStatusReadModel')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
    .take(budget.remaining + 1);
  if (rows.length > budget.remaining) throw operationLimitError('status row');
  budget.remaining -= rows.length;
  return rows;
}

interface ValidationContext {
  requestedBy: Id<'users'>;
  machine: Doc<'chatroom_machines'>;
  availability: HarnessAvailability;
  harnessModels: Map<string, string[] | null>;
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

// ─── Plan ────────────────────────────────────────────────────────────────────

interface CandidateTarget {
  room: Doc<'chatroom_rooms'>;
  workspace: Doc<'chatroom_workspaces'>;
  team: AssignmentToken | null;
}

function isCandidateRoom(room: Doc<'chatroom_rooms'>, requestedBy: Id<'users'>): boolean {
  return room.ownerId === requestedBy && room.status === 'active' && isMainChatroom(room);
}

// fallow-ignore-next-line complexity
async function loadCandidateRooms(
  ctx: DbCtx,
  args: {
    sourceChatroomId: Id<'chatroom_rooms'>;
    sourceMachineId: string;
    requestedBy: Id<'users'>;
  }
): Promise<Doc<'chatroom_rooms'>[]> {
  const workspaceRows = await ctx.db
    .query('chatroom_workspaces')
    .withIndex('by_machine_removedAt', (q) =>
      q.eq('machineId', args.sourceMachineId).eq('removedAt', undefined)
    )
    .take(APPLY_TO_MACHINE_BUDGET.workspaceScan + 1);
  if (workspaceRows.length > APPLY_TO_MACHINE_BUDGET.workspaceScan) {
    throw operationLimitError('machine workspace');
  }

  const rooms: Doc<'chatroom_rooms'>[] = [];
  const seen = new Set<Id<'chatroom_rooms'>>();
  for (const workspace of workspaceRows) {
    if (seen.has(workspace.chatroomId)) continue;
    seen.add(workspace.chatroomId);
    if (workspace.chatroomId === args.sourceChatroomId) continue;
    const room = await ctx.db.get('chatroom_rooms', workspace.chatroomId);
    if (room && isCandidateRoom(room, args.requestedBy)) rooms.push(room);
  }
  if (rooms.length > APPLY_TO_MACHINE_BUDGET.targets) {
    throw operationLimitError('target chatroom');
  }
  return sortByLastActivity(rooms);
}

async function resolveCandidateTargets(
  ctx: DbCtx,
  args: {
    sourceChatroomId: Id<'chatroom_rooms'>;
    sourceMachineId: string;
    requestedBy: Id<'users'>;
  }
): Promise<CandidateTarget[]> {
  const candidates: CandidateTarget[] = [];
  for (const room of await loadCandidateRooms(ctx, args)) {
    const workspace = await getPrimaryWorkspaceForChatroom(ctx, room._id);
    if (!workspace || workspace.machineId !== args.sourceMachineId) continue;
    const activeTeam = await getActiveTeamStructure(ctx, room._id);
    candidates.push({ room, workspace, team: toAssignmentToken(activeTeam) });
  }
  return candidates;
}

async function changedSameTeamEntries(
  ctx: DbCtx,
  input: {
    chatroomId: Id<'chatroom_rooms'>;
    workspace: Doc<'chatroom_workspaces'>;
    entries: readonly AgentModelPresetEntry[];
    scope: PresetScope;
    context: ValidationContext;
  }
): Promise<{ entry: AgentModelPresetEntry; target: AgentConfigTarget }[]> {
  const changed: { entry: AgentModelPresetEntry; target: AgentConfigTarget }[] = [];
  for (const entry of input.entries) {
    const target = await buildEntryTarget(ctx, {
      chatroomId: input.chatroomId,
      workspace: input.workspace,
      scope: input.scope,
      role: entry.role,
    });
    if (await isEntryChanged(ctx, { target, entry, context: input.context })) {
      changed.push({ entry, target });
    }
  }
  return changed;
}

function isRestartableRunningRole(
  target: AgentConfigTarget,
  statusRows: readonly StatusRow[]
): boolean {
  const previous = target.previous;
  if (!previous || isCustomSnapshot(previous)) return false;
  if (!isTargetRunningFromRows(statusRows, target)) return false;
  return blockedRestartReason({ stopPending: false, previous }) === null;
}

async function countRestartableRoles(
  ctx: DbCtx,
  input: {
    changed: readonly { entry: AgentModelPresetEntry; target: AgentConfigTarget }[];
    statusRows: readonly StatusRow[];
    context: ValidationContext;
  }
): Promise<number> {
  let count = 0;
  for (const item of input.changed) {
    if (!isRestartableRunningRole(item.target, input.statusRows)) continue;
    const proposed = await validateEntry(ctx, input.context, item.target, item.entry);
    if (proposed.usable) count += 1;
  }
  return count;
}

interface PlanTargetOutcome {
  planTarget: ApplyToMachinePlanTarget;
  counts: ApplyToMachinePlanCounts;
}

function planTargetOf(
  chatroomId: Id<'chatroom_rooms'>,
  displayName: string,
  kind: ApplyToMachinePlanTargetKind,
  reason?: string | undefined
): ApplyToMachinePlanTarget {
  return {
    chatroomId,
    displayName,
    kind,
    ...(reason === undefined ? {} : { reason }),
  };
}

// fallow-ignore-next-line complexity
async function classifyPlanTarget(
  ctx: DbCtx,
  input: {
    candidate: CandidateTarget;
    entries: readonly AgentModelPresetEntry[];
    scope: PresetScope;
    context: ValidationContext;
    sourceTeamName: string;
    budget: StatusRowBudget;
  }
): Promise<PlanTargetOutcome> {
  const { candidate } = input;
  const chatroomId = candidate.room._id;
  const displayName = displayNameFor({
    room: candidate.room,
    chatroomId,
    activeTeamStructureId: candidate.team?.teamStructureId ?? null,
    sourceTeamName: input.sourceTeamName,
  });
  const delta = emptyCounts();

  if (await findTeamSwitchStop(ctx, { chatroomId })) {
    delta.skipped = 1;
    return {
      planTarget: planTargetOf(chatroomId, displayName, 'skipped', TEAM_STOP_PENDING_MESSAGE),
      counts: delta,
    };
  }
  if (candidate.team?.teamStructureId !== input.scope.teamStructureId) {
    const statusRows = await readTargetStatusRows(ctx, chatroomId, input.budget);
    const workspaces = await listActiveWorkspaces(ctx, chatroomId);
    delta.teamSwitched = 1;
    delta.runningAgentsToStop = liveSwitchSlotKeys(
      statusRows,
      new Map(workspaces.map((workspace) => [workspace._id, workspace]))
    ).size;
    return { planTarget: planTargetOf(chatroomId, displayName, 'team_switch'), counts: delta };
  }
  if (input.entries.length === 0) {
    delta.alreadyMatching = 1;
    return { planTarget: planTargetOf(chatroomId, displayName, 'unchanged'), counts: delta };
  }

  const changed = await changedSameTeamEntries(ctx, {
    chatroomId,
    workspace: candidate.workspace,
    entries: input.entries,
    scope: input.scope,
    context: input.context,
  });
  if (changed.length === 0) {
    delta.alreadyMatching = 1;
    return { planTarget: planTargetOf(chatroomId, displayName, 'unchanged'), counts: delta };
  }
  const statusRows = await readTargetStatusRows(ctx, chatroomId, input.budget);
  delta.agentSettingsUpdated = 1;
  delta.runningAgentsToRestart = await countRestartableRoles(ctx, {
    changed,
    statusRows,
    context: input.context,
  });
  return { planTarget: planTargetOf(chatroomId, displayName, 'update'), counts: delta };
}

export async function getApplyToMachinePlan(
  ctx: QueryCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    workspaceId: Id<'chatroom_workspaces'>;
    requestedBy: Id<'users'>;
  }
): Promise<ApplyToMachinePlan> {
  const resolved = await resolvePresetScope(ctx, args);
  if (!resolved.ok) return unavailablePlan(unavailableReason(resolved));
  const { scope } = resolved;

  const entries = await collectEntries(ctx, scope, args.chatroomId);
  const machines = await loadWorkspaceMachines(ctx, [scope.workspace]);
  const labels = buildWorkspaceLabelMap([scope.workspace], machines);
  const sourceTeamName = getTeamStructure({ teamId: scope.teamId }).teamName;

  const candidates = await resolveCandidateTargets(ctx, {
    sourceChatroomId: args.chatroomId,
    sourceMachineId: scope.machine.machineId,
    requestedBy: args.requestedBy,
  });
  assertPairBudget(candidates.length, entries.length);

  const context: ValidationContext = {
    requestedBy: args.requestedBy,
    machine: scope.machine,
    availability: { harnesses: await readMachineAvailableHarnesses(ctx, scope.machine.machineId) },
    harnessModels: new Map(),
  };
  const budget: StatusRowBudget = { remaining: APPLY_TO_MACHINE_BUDGET.statusRows };
  const targets: ApplyToMachinePlanTarget[] = [];
  const reviewed: ApplyToMachineReviewTarget[] = [];
  const counts = emptyCounts();

  for (const candidate of candidates) {
    reviewed.push({
      chatroomId: candidate.room._id,
      workspaceId: candidate.workspace._id,
      team: candidate.team,
    });
    const outcome = await classifyPlanTarget(ctx, {
      candidate,
      entries,
      scope,
      context,
      sourceTeamName,
      budget,
    });
    targets.push(outcome.planTarget);
    addCounts(counts, outcome.counts);
  }

  const sourceDigest = await applyToMachineSourceDigest({
    chatroomId: args.chatroomId,
    workspaceId: scope.workspace._id,
    machineId: scope.machine.machineId,
    team: scope.activeTeam,
    entries,
  });

  return {
    source: {
      teamStructureId: scope.teamStructureId,
      teamName: sourceTeamName,
      workspaceLabel: labels.get(scope.workspace._id) ?? scope.workspace.workingDir,
      hasSavedSettings: entries.length > 0,
    },
    targets,
    counts,
    token: encodeApplyToMachineToken({ v: 1, source: sourceDigest, targets: reviewed }),
    unavailable: null,
  };
}

// ─── Apply ───────────────────────────────────────────────────────────────────

interface DecodedTokenTarget {
  chatroomId: Id<'chatroom_rooms'>;
  rawChatroomId: string;
  workspaceId: Id<'chatroom_workspaces'>;
  team: AssignmentToken | null;
}

interface ApplySourceContext extends ValidationContext {
  sourceChatroomId: Id<'chatroom_rooms'>;
  scope: PresetScope;
  entries: readonly AgentModelPresetEntry[];
  sourceTeamName: string;
  statusBudget: StatusRowBudget;
}

type FailedRole = { role: string; reason: string };

interface PlannedWrite {
  role: string;
  target: AgentConfigTarget;
  effective: EffectiveConfig;
}

interface PlannedSkip {
  kind: 'skipped';
  chatroomId: Id<'chatroom_rooms'>;
  displayName: string;
  reason: string;
}

interface PlannedTeamSwitch {
  kind: 'team_switch';
  chatroomId: Id<'chatroom_rooms'>;
  displayName: string;
  workspace: Doc<'chatroom_workspaces'>;
  team: AssignmentToken | null;
  saves: PlannedWrite[];
  failedRoles: FailedRole[];
}

type RoleDecision =
  | { role: string; kind: 'unchanged' }
  | { role: string; kind: 'failed'; reason: string }
  | { role: string; kind: 'changed'; target: AgentConfigTarget; effective: EffectiveConfig };

interface PlannedSameTeam {
  kind: 'same_team';
  chatroomId: Id<'chatroom_rooms'>;
  displayName: string;
  statusRows: readonly StatusRow[];
  writes: PlannedWrite[];
  failedRoles: FailedRole[];
}

type PlannedTarget = PlannedSkip | PlannedTeamSwitch | PlannedSameTeam;

type EntryEvaluation =
  | { kind: 'failed'; reason: string }
  | {
      kind: 'usable';
      target: AgentConfigTarget;
      proposed: Extract<ProposedWorkspaceConfig, { usable: true }>;
    };

function requireTokenId<TableName extends 'chatroom_rooms' | 'chatroom_workspaces'>(
  ctx: DbCtx,
  table: TableName,
  id: string
): Id<TableName> {
  const normalized = ctx.db.normalizeId(table, id);
  if (normalized === null) throw invalidReviewToken();
  return normalized;
}

function skippedTarget(
  chatroomId: Id<'chatroom_rooms'>,
  displayName: string,
  reason: string
): PlannedSkip {
  return { kind: 'skipped', chatroomId, displayName, reason };
}

async function evaluateEntry(
  ctx: MutationCtx,
  context: ApplySourceContext,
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
    context: ApplySourceContext;
    chatroomId: Id<'chatroom_rooms'>;
    workspace: Doc<'chatroom_workspaces'>;
    team: AssignmentToken | null;
    displayName: string;
  }
): Promise<PlannedTeamSwitch> {
  const { context } = input;
  const saves: PlannedWrite[] = [];
  const failedRoles: FailedRole[] = [];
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
    displayName: input.displayName,
    workspace: input.workspace,
    team: input.team,
    saves,
    failedRoles,
  };
}

async function decideSameTeamRoles(
  ctx: MutationCtx,
  input: {
    context: ApplySourceContext;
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
): FailedRole | null {
  const previous = decision.target.previous;
  if (!previous || !isTargetRunningFromRows(statusRows, decision.target)) return null;
  const blocked = blockedRestartReason({ stopPending: false, previous });
  return blocked ? { role: decision.role, reason: blocked.message } : null;
}

// fallow-ignore-next-line complexity
function collectSameTeamWrites(
  decisions: readonly RoleDecision[],
  statusRows: readonly StatusRow[]
): { writes: PlannedWrite[]; failedRoles: FailedRole[] } {
  const writes: PlannedWrite[] = [];
  const failedRoles: FailedRole[] = [];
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

async function planSameTeamTarget(
  ctx: MutationCtx,
  input: {
    context: ApplySourceContext;
    chatroomId: Id<'chatroom_rooms'>;
    workspace: Doc<'chatroom_workspaces'>;
    displayName: string;
  }
): Promise<PlannedSameTeam> {
  const decisions = await decideSameTeamRoles(ctx, input);
  const needsStatusRows = decisions.some(
    (decision) => decision.kind === 'changed' && decision.target.previous !== null
  );
  const statusRows = needsStatusRows
    ? await readTargetStatusRows(ctx, input.chatroomId, input.context.statusBudget)
    : [];
  const { writes, failedRoles } = collectSameTeamWrites(decisions, statusRows);
  return {
    kind: 'same_team',
    chatroomId: input.chatroomId,
    displayName: input.displayName,
    statusRows,
    writes,
    failedRoles,
  };
}

function isEligibleTokenTarget(room: Doc<'chatroom_rooms'>, context: ApplySourceContext): boolean {
  return (
    room._id !== context.sourceChatroomId &&
    room.ownerId === context.requestedBy &&
    room.status === 'active' &&
    isMainChatroom(room)
  );
}

async function reviewedTargetWorkspace(
  ctx: MutationCtx,
  tokenTarget: DecodedTokenTarget,
  context: ApplySourceContext
): Promise<Doc<'chatroom_workspaces'> | null> {
  const workspace = await getPrimaryWorkspaceForChatroom(ctx, tokenTarget.chatroomId);
  if (!workspace) return null;
  if (workspace._id !== tokenTarget.workspaceId) return null;
  if (workspace.machineId !== context.machine.machineId) return null;
  return workspace;
}

// fallow-ignore-next-line complexity
async function planApplyTarget(
  ctx: MutationCtx,
  tokenTarget: DecodedTokenTarget,
  context: ApplySourceContext
): Promise<PlannedTarget> {
  const room = await ctx.db.get('chatroom_rooms', tokenTarget.chatroomId);
  if (!room) {
    return skippedTarget(
      tokenTarget.chatroomId,
      tokenTarget.rawChatroomId,
      APPLY_TO_MACHINE_MESSAGES.staleTargetReason
    );
  }
  const activeTeam = await getActiveTeamStructure(ctx, tokenTarget.chatroomId);
  const currentTeam = toAssignmentToken(activeTeam);
  const displayName = displayNameFor({
    room,
    chatroomId: tokenTarget.rawChatroomId,
    activeTeamStructureId: activeTeam?.teamStructureId ?? null,
    sourceTeamName: context.sourceTeamName,
  });

  if (!isEligibleTokenTarget(room, context)) {
    return skippedTarget(
      tokenTarget.chatroomId,
      displayName,
      APPLY_TO_MACHINE_MESSAGES.staleTargetReason
    );
  }
  const workspace = await reviewedTargetWorkspace(ctx, tokenTarget, context);
  if (!workspace || !teamTokenEquals(currentTeam, tokenTarget.team)) {
    return skippedTarget(
      tokenTarget.chatroomId,
      displayName,
      APPLY_TO_MACHINE_MESSAGES.staleTargetReason
    );
  }

  if (await findTeamSwitchStop(ctx, { chatroomId: tokenTarget.chatroomId })) {
    return skippedTarget(tokenTarget.chatroomId, displayName, TEAM_STOP_PENDING_MESSAGE);
  }
  if (currentTeam?.teamStructureId !== context.scope.teamStructureId) {
    return planTeamSwitchTarget(ctx, {
      context,
      chatroomId: tokenTarget.chatroomId,
      workspace,
      team: tokenTarget.team,
      displayName,
    });
  }
  return planSameTeamTarget(ctx, {
    context,
    chatroomId: tokenTarget.chatroomId,
    workspace,
    displayName,
  });
}

function withFailedRoles(
  base: ApplyToMachineTargetResult,
  failedRoles: readonly FailedRole[]
): ApplyToMachineTargetResult {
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
  context: ApplySourceContext
): Promise<ApplyToMachineTargetResult> {
  const switched = await updateTeam(ctx, {
    chatroomId: plan.chatroomId,
    userId: context.requestedBy,
    teamStructureId: context.scope.teamStructureId,
    confirmation: 'confirmed',
    expectedTeam: plan.team,
  });
  if (switched.outcome !== 'switched') {
    return {
      chatroomId: plan.chatroomId,
      displayName: plan.displayName,
      outcome: 'skipped',
      reason: APPLY_TO_MACHINE_MESSAGES.staleTargetReason,
    };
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
  return withFailedRoles(
    { chatroomId: plan.chatroomId, displayName: plan.displayName, outcome: 'team_switched' },
    plan.failedRoles
  );
}

async function applySameTeamTarget(
  ctx: MutationCtx,
  plan: PlannedSameTeam,
  context: ApplySourceContext
): Promise<ApplyToMachineTargetResult> {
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
      chatroomId: plan.chatroomId,
      displayName: plan.displayName,
      outcome: sameTeamOutcome({
        restarted,
        saved,
        failed: plan.failedRoles.length > 0,
      }),
    },
    plan.failedRoles
  );
}

async function applyPlannedTarget(
  ctx: MutationCtx,
  plan: PlannedTarget,
  context: ApplySourceContext
): Promise<ApplyToMachineTargetResult> {
  if (plan.kind === 'skipped') {
    return {
      chatroomId: plan.chatroomId,
      displayName: plan.displayName,
      outcome: 'skipped',
      reason: plan.reason,
    };
  }
  if (plan.kind === 'team_switch') return applyTeamSwitchTarget(ctx, plan, context);
  return applySameTeamTarget(ctx, plan, context);
}

// fallow-ignore-next-line complexity
export async function applyToMachine(
  ctx: MutationCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    workspaceId: Id<'chatroom_workspaces'>;
    token: string;
    requestedBy: Id<'users'>;
  }
): Promise<ApplyToMachineResult> {
  const payload = parseApplyToMachineToken(args.token);
  if (!payload) throw invalidReviewToken();
  if (payload.targets.length > APPLY_TO_MACHINE_BUDGET.targets) {
    throw operationLimitError('target chatroom');
  }
  const decodedTargets: DecodedTokenTarget[] = payload.targets.map((target) => ({
    chatroomId: requireTokenId(ctx, 'chatroom_rooms', target.chatroomId),
    rawChatroomId: target.chatroomId,
    workspaceId: requireTokenId(ctx, 'chatroom_workspaces', target.workspaceId),
    team: target.team,
  }));

  const resolved = await resolvePresetScope(ctx, args);
  if (!resolved.ok) return { outcome: 'stale_source' };
  const { scope } = resolved;
  const entries = await collectEntries(ctx, scope, args.chatroomId);
  assertPairBudget(payload.targets.length, entries.length);

  const sourceDigest = await applyToMachineSourceDigest({
    chatroomId: args.chatroomId,
    workspaceId: scope.workspace._id,
    machineId: scope.machine.machineId,
    team: scope.activeTeam,
    entries,
  });
  if (sourceDigest !== payload.source) return { outcome: 'stale_source' };

  const context: ApplySourceContext = {
    sourceChatroomId: args.chatroomId,
    requestedBy: args.requestedBy,
    scope,
    entries,
    machine: scope.machine,
    availability: { harnesses: await readMachineAvailableHarnesses(ctx, scope.machine.machineId) },
    harnessModels: new Map(),
    sourceTeamName: getTeamStructure({ teamId: scope.teamId }).teamName,
    statusBudget: { remaining: APPLY_TO_MACHINE_BUDGET.statusRows },
  };

  const plans: PlannedTarget[] = [];
  for (const target of decodedTargets) {
    plans.push(await planApplyTarget(ctx, target, context));
  }

  const results: ApplyToMachineTargetResult[] = [];
  for (const plan of plans) {
    results.push(await applyPlannedTarget(ctx, plan, context));
  }
  return { outcome: 'complete', targets: results };
}
