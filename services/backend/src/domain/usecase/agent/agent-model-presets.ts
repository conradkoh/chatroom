/**
 * Agent model presets: list, preview, editor seeds, write and delete.
 *
 * Scope is one user, one machine, and one canonical team kind (for example
 * `trio`). A preset is not a `TeamPreset`: it is a named harness and model
 * snapshot per role, and it never stores a machine, workspace or working
 * directory. Apply targets the active workspace, so those values cannot travel
 * in the preset.
 *
 * The list and preview reads are strictly read-only and never read the daemon-fed
 * role status projection; liveness belongs to the apply mutation and the daemon.
 */

import { isSelectableTeamPresetId } from '@workspace/shared/domain/team-kind';
import { ConvexError } from 'convex/values';

import { buildWorkspaceLabelMap, loadWorkspaceMachines } from './agent-workspace-labels';
import {
  readMachineAvailableHarnesses,
  type HarnessAvailability,
} from './assert-agent-harness-available';
import { getLastSentLaunchRequestForRole } from './get-last-sent-launch-request';
import { buildAgentConfigTarget } from './resolve-agent-config-target';
import {
  resolveSavedWorkspaceAgentConfig,
  type AgentConfigReason,
} from './resolve-workspace-agent-config';
import { BACKEND_ERROR_CODES } from '../../../../config/errorCodes';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { isAgentHarness, type AgentHarness, type AgentType } from '../../entities/agent';
import {
  AGENT_MODEL_PRESET_LIMIT,
  AGENT_MODEL_PRESET_LIMITS,
  AGENT_MODEL_PRESET_NAME_MAX_LENGTH,
  AGENT_MODEL_PRESET_SELECTION_CLEANUP_LIMIT,
  agentModelPresetNameKey,
  isAgentModelPresetNameValid,
  normalizeAgentModelPresetName,
} from '../../entities/agent-model-preset';
import type {
  AgentModelPresetEntry,
  AgentModelPresetLimits,
} from '../../entities/agent-model-preset';
import { DEFAULT_TEAM_PRESET_ID, getTeamStructure } from '../../entities/team-presets';
import { isActiveWorkspace } from '../../entities/workspace';
import { resolveMainParentChatroom } from '../chatroom/resolve-main-parent-chatroom';
import {
  resolveActiveTeam,
  toAssignmentToken,
  type AssignmentToken,
} from '../team/active-team-structure';
import { getPrimaryWorkspaceForChatroom } from '../workspace/get-primary-workspace-for-chatroom';

type DbCtx = QueryCtx | MutationCtx;
type ChatroomId = Id<'chatroom_rooms'>;
type WorkspaceId = Id<'chatroom_workspaces'>;
export type PresetId = Id<'chatroom_agentModelPresets'>;
type PresetRow = Doc<'chatroom_agentModelPresets'>;
type SelectionRow = Doc<'chatroom_agentModelPresetSelections'>;

// ─── Result contracts ────────────────────────────────────────────────────────

export type AgentModelPresetSummary = { presetId: PresetId; name: string };

export type AgentModelPresetListResult = {
  activeTeam: AssignmentToken | null;
  limits: AgentModelPresetLimits;
  presets: AgentModelPresetSummary[];
  activePreset: (AgentModelPresetSummary & { modified: boolean }) | null;
  /** True when at least one active-team role has a snapshot in this workspace. */
  hasSavedConfiguration: boolean;
  unavailable?: AgentConfigReason | undefined;
};

export type EphemeralCreatePresetOptionsResult =
  | {
      available: true;
      /** The team kind the child will have: the chosen preset kind, else the parent kind. */
      teamKind: string;
      /**
       * The parent active team kind, or its custom structure id.
       * An unassigned parent yields `trio-v2`.
       */
      parentTeamKind: string;
      /** True when "Inherit from parent" applies: `teamKind === parentTeamKind`. */
      inheritAvailable: boolean;
      /** The parent active preset when `inheritAvailable`; else null. */
      inheritedPreset: AgentModelPresetSummary | null;
      /** The owner presets for the parent source machine and `teamKind`. */
      presets: AgentModelPresetSummary[];
    }
  | { available: false; reason: 'not-main' | 'workspace-missing' };

export type AgentModelPresetPreviewSlot = {
  role: string;
  entry: AgentModelPresetEntry;
  previous: { agentHarness: string; model: string } | null;
  kind: 'unchanged' | 'change' | 'configure' | 'failed';
  /** Only `role_not_in_team` and `custom_agent`. Availability fails at apply. */
  reason?: AgentConfigReason | undefined;
};

export type AgentModelPresetPreviewResult = {
  activeTeam: AssignmentToken | null;
  preset: { presetId: PresetId; name: string; updatedAt: number } | null;
  workspace: { workspaceId: WorkspaceId; workspaceLabel: string } | null;
  slots: AgentModelPresetPreviewSlot[];
  unavailable?: AgentConfigReason | undefined;
};

export interface AgentModelPresetEditorSeedRow {
  role: string;
  agentType: AgentType;
  /** A known harness, or empty string when the role has no complete pair. */
  agentHarness: AgentHarness | '';
  /** Empty string when the role has no complete pair. */
  model: string;
  /** True for an optional (ephemeral) team role; false for a permanent role. */
  optional: boolean;
}

export type AgentModelPresetEditorSeedsResult = {
  /** Active workspace machine id, or null when `unavailable` is set. */
  machineId: string | null;
  /** Edited preset identity and revision; null in create mode or on unavailable. */
  preset: { presetId: PresetId; name: string; updatedAt: number } | null;
  /** One row per active remote team role, in team order; excludes `user`. */
  seeds: AgentModelPresetEditorSeedRow[];
  unavailable?: AgentConfigReason | undefined;
};

export type AgentModelPresetEntryInput = {
  role: string;
  /** Runtime-checked with `isAgentHarness`; unknown values return `invalid_entries`. */
  agentHarness: string;
  model: string;
};

export type AgentModelPresetEditTarget = {
  presetId: PresetId;
  /** The `updatedAt` returned with the seeded editor data. */
  expectedUpdatedAt: number;
};

export type WriteAgentModelPresetResult =
  | { outcome: 'saved'; presetId: PresetId; name: string; replaced: boolean }
  | { outcome: 'invalid_name'; message: string; limits: AgentModelPresetLimits }
  | { outcome: 'invalid_entries'; message: string }
  | { outcome: 'stale_preset'; message: string }
  | { outcome: 'limit_reached'; message: string; limit: number }
  | { outcome: 'no_configuration'; message: string }
  | { outcome: 'unavailable'; reason: AgentConfigReason };

export type DeleteAgentModelPresetResult = { outcome: 'deleted' | 'not_found' };

// ─── Scope ───────────────────────────────────────────────────────────────────

export interface PresetScope {
  activeTeam: AssignmentToken;
  teamStructureId: string;
  /** Canonical team kind, e.g. `trio`. */
  teamId: string;
  roles: readonly { role: string; optional: boolean }[];
  workspace: Doc<'chatroom_workspaces'>;
  machine: Doc<'chatroom_machines'>;
}

/** The preset fit scope: one owner, one machine and one canonical team kind. */
export interface PresetFitScope {
  teamId: string;
  machineId: string;
}

export type ScopeResult =
  | { ok: true; scope: PresetScope }
  /** No active team assignment: the caller reports `activeTeam: null` and no reason. */
  | { ok: false; kind: 'no_team' }
  | { ok: false; kind: 'unavailable'; reason: AgentConfigReason };

export function presetReason(code: AgentConfigReason['code'], message: string): AgentConfigReason {
  return { code, message };
}

/** One reason for a scope that cannot be used; the no-team case gets its own message. */
export function unavailableScopeReason(
  result: Exclude<ScopeResult, { ok: true }>
): AgentConfigReason {
  return result.kind === 'unavailable'
    ? result.reason
    : presetReason('role_not_in_team', 'This chatroom has no active team');
}

// fallow-ignore-next-line complexity
async function resolveScopeWorkspace(
  ctx: DbCtx,
  args: { chatroomId: ChatroomId; workspaceId: WorkspaceId; requestedBy: Id<'users'> }
): Promise<
  | { ok: true; workspace: Doc<'chatroom_workspaces'>; machine: Doc<'chatroom_machines'> }
  | { ok: false; reason: AgentConfigReason }
> {
  const workspace = await ctx.db.get('chatroom_workspaces', args.workspaceId);
  if (
    !workspace ||
    workspace.chatroomId !== args.chatroomId ||
    !isActiveWorkspace(workspace.removedAt)
  ) {
    return {
      ok: false,
      reason: presetReason(
        'inactive_workspace',
        'The requested workspace is not active in this chatroom'
      ),
    };
  }
  const machine = await ctx.db
    .query('chatroom_machines')
    .withIndex('by_machineId', (q) => q.eq('machineId', workspace.machineId))
    .first();
  if (!machine || machine.userId !== args.requestedBy) {
    return {
      ok: false,
      reason: presetReason(
        'workspace_machine_unavailable',
        `Machine ${workspace.machineId} is not registered to this user`
      ),
    };
  }
  return { ok: true, workspace, machine };
}

/**
 * Resolves the active team, the active workspace and the owning machine once.
 * Every entry point uses this so ownership, activity and the team kind cannot
 * drift between list, preview, save and apply.
 */
export async function resolvePresetScope(
  ctx: DbCtx,
  args: { chatroomId: ChatroomId; workspaceId: WorkspaceId; requestedBy: Id<'users'> }
): Promise<ScopeResult> {
  const resolved = await resolveActiveTeam(ctx, args.chatroomId);
  if (!resolved) return { ok: false, kind: 'no_team' };
  const activeTeam = toAssignmentToken(resolved.active);
  if (!activeTeam) return { ok: false, kind: 'no_team' };

  const scoped = await resolveScopeWorkspace(ctx, args);
  if (!scoped.ok) return { ok: false, kind: 'unavailable', reason: scoped.reason };

  return {
    ok: true,
    scope: {
      activeTeam,
      teamStructureId: resolved.active.teamStructureId,
      teamId: resolved.structure.teamId,
      roles: resolved.structure.roles,
      workspace: scoped.workspace,
      machine: scoped.machine,
    },
  };
}

// ─── Shared reads ────────────────────────────────────────────────────────────

/** One bounded list of a user's presets for a machine and team kind. */
async function readPresetRows(
  ctx: DbCtx,
  args: { userId: Id<'users'>; machineId: string; teamId: string }
): Promise<PresetRow[]> {
  return ctx.db
    .query('chatroom_agentModelPresets')
    .withIndex('by_user_machine_team', (q) =>
      q.eq('userId', args.userId).eq('machineId', args.machineId).eq('teamId', args.teamId)
    )
    .take(AGENT_MODEL_PRESET_LIMIT);
}

async function readPresetsInScope(
  ctx: DbCtx,
  scope: Pick<PresetScope, 'teamId' | 'machine'>,
  requestedBy: Id<'users'>
): Promise<PresetRow[]> {
  return readPresetRows(ctx, {
    userId: requestedBy,
    machineId: scope.machine.machineId,
    teamId: scope.teamId,
  });
}

/** The one selection row for a chatroom, or null. */
export async function readSelection(
  ctx: DbCtx,
  chatroomId: ChatroomId
): Promise<SelectionRow | null> {
  return (
    (await ctx.db
      .query('chatroom_agentModelPresetSelections')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .first()) ?? null
  );
}

/** A preset only resolves when its owner, machine and team kind match the scope. */
export function presetFitsScope(
  preset: PresetRow | null,
  scope: PresetFitScope,
  requestedBy: Id<'users'>
): preset is PresetRow {
  return (
    preset !== null &&
    preset.userId === requestedBy &&
    preset.machineId === scope.machineId &&
    preset.teamId === scope.teamId
  );
}

/** The remote team roles, excluding the reserved human `user` role. */
export function remoteRoles(scope: PresetScope): { role: string; optional: boolean }[] {
  return scope.roles.filter((entry) => entry.role.trim().toLowerCase() !== 'user');
}

function savedSnapshot(
  ctx: DbCtx,
  scope: PresetScope,
  args: { chatroomId: ChatroomId; role: string }
) {
  return getLastSentLaunchRequestForRole(ctx, {
    chatroomId: args.chatroomId,
    role: args.role,
    teamStructureId: scope.teamStructureId,
    workspaceId: scope.workspace._id,
    workspace: scope.workspace,
  });
}

/** True when at least one active-team role has a saved snapshot in this workspace. */
async function hasSavedConfiguration(
  ctx: DbCtx,
  scope: PresetScope,
  chatroomId: ChatroomId
): Promise<boolean> {
  for (const entry of remoteRoles(scope)) {
    if (await savedSnapshot(ctx, scope, { chatroomId, role: entry.role })) return true;
  }
  return false;
}

/**
 * True when any preset role has no snapshot, a different harness, or a trimmed
 * model mismatch. Roles outside the preset never set the marker.
 */
// fallow-ignore-next-line complexity
async function isPresetModified(
  ctx: DbCtx,
  args: { chatroomId: ChatroomId; scope: PresetScope; entries: readonly AgentModelPresetEntry[] }
): Promise<boolean> {
  for (const entry of args.entries) {
    const snapshot = await savedSnapshot(ctx, args.scope, {
      chatroomId: args.chatroomId,
      role: entry.role,
    });
    if (!snapshot) return true;
    if (snapshot.agentHarness !== entry.agentHarness) return true;
    if (snapshot.model.trim() !== entry.model.trim()) return true;
  }
  return false;
}

/** Collects one entry per configured remote role, in the active team's role order. */
export async function collectEntries(
  ctx: DbCtx,
  scope: PresetScope,
  chatroomId: ChatroomId
): Promise<AgentModelPresetEntry[]> {
  const entries: AgentModelPresetEntry[] = [];
  for (const member of remoteRoles(scope)) {
    const snapshot = await savedSnapshot(ctx, scope, { chatroomId, role: member.role });
    if (!snapshot) continue;
    entries.push({ role: member.role, agentHarness: snapshot.agentHarness, model: snapshot.model });
  }
  return entries;
}

// ─── List ────────────────────────────────────────────────────────────────────

async function resolveActivePresetSummary(
  ctx: QueryCtx,
  args: { chatroomId: ChatroomId; scope: PresetScope; requestedBy: Id<'users'> }
): Promise<(AgentModelPresetSummary & { modified: boolean }) | null> {
  const selection = await readSelection(ctx, args.chatroomId);
  if (selection === null) return null;
  const selected = await ctx.db.get('chatroom_agentModelPresets', selection.presetId);
  if (
    !presetFitsScope(
      selected,
      { teamId: args.scope.teamId, machineId: args.scope.machine.machineId },
      args.requestedBy
    )
  ) {
    return null;
  }
  return {
    presetId: selected._id,
    name: selected.name,
    modified: await isPresetModified(ctx, {
      chatroomId: args.chatroomId,
      scope: args.scope,
      entries: selected.entries,
    }),
  };
}

export async function listAgentModelPresets(
  ctx: QueryCtx,
  args: { chatroomId: ChatroomId; workspaceId: WorkspaceId; requestedBy: Id<'users'> }
): Promise<AgentModelPresetListResult> {
  const resolved = await resolvePresetScope(ctx, args);
  if (!resolved.ok) {
    return {
      activeTeam: null,
      limits: AGENT_MODEL_PRESET_LIMITS,
      presets: [],
      activePreset: null,
      hasSavedConfiguration: false,
      ...(resolved.kind === 'unavailable' ? { unavailable: resolved.reason } : {}),
    };
  }
  const { scope } = resolved;
  const rows = await readPresetsInScope(ctx, scope, args.requestedBy);
  return {
    activeTeam: scope.activeTeam,
    limits: AGENT_MODEL_PRESET_LIMITS,
    presets: rows.map((preset) => ({ presetId: preset._id, name: preset.name })),
    activePreset: await resolveActivePresetSummary(ctx, {
      chatroomId: args.chatroomId,
      scope,
      requestedBy: args.requestedBy,
    }),
    hasSavedConfiguration: await hasSavedConfiguration(ctx, scope, args.chatroomId),
  };
}

async function readParentPresetSummary(
  ctx: QueryCtx,
  args: { chatroomId: ChatroomId; scope: PresetFitScope; requestedBy: Id<'users'> }
): Promise<AgentModelPresetSummary | null> {
  const selection = await readSelection(ctx, args.chatroomId);
  if (selection === null) return null;
  const preset = await ctx.db.get('chatroom_agentModelPresets', selection.presetId);
  return presetFitsScope(preset, args.scope, args.requestedBy)
    ? { presetId: preset._id, name: preset.name }
    : null;
}

/**
 * The preset options the ephemeral create dialog offers for one addressed
 * chatroom and one team choice. Read only; never writes.
 */
// fallow-ignore-next-line complexity
export async function listEphemeralCreatePresetOptions(
  ctx: QueryCtx,
  args: {
    parentChatroomId: ChatroomId;
    teamPresetId?: string | undefined;
    requestedBy: Id<'users'>;
  }
): Promise<EphemeralCreatePresetOptionsResult> {
  if (args.teamPresetId !== undefined && !isSelectableTeamPresetId(args.teamPresetId)) {
    throw new ConvexError({
      code: BACKEND_ERROR_CODES.VALIDATION_ERROR,
      message: 'teamPresetId must be a selectable team preset',
      fields: ['teamPresetId'],
    });
  }
  const lookup = await resolveMainParentChatroom(ctx, {
    userId: args.requestedBy,
    chatroomId: args.parentChatroomId,
  });
  if (lookup.status !== 'resolved') return { available: false, reason: 'not-main' };
  const parent = lookup.parent;
  const workspace = await getPrimaryWorkspaceForChatroom(ctx, parent._id);
  if (workspace === null) return { available: false, reason: 'workspace-missing' };

  const resolved = await resolveActiveTeam(ctx, parent._id);
  const parentTeamKind = resolved === null ? DEFAULT_TEAM_PRESET_ID : resolved.structure.teamId;
  const teamKind =
    args.teamPresetId === undefined
      ? parentTeamKind
      : getTeamStructure({ teamId: args.teamPresetId }).teamId;
  const inheritAvailable = teamKind === parentTeamKind;
  const machineId = workspace.machineId;

  const rows = await readPresetRows(ctx, {
    userId: args.requestedBy,
    machineId,
    teamId: teamKind,
  });
  return {
    available: true,
    teamKind,
    parentTeamKind,
    inheritAvailable,
    inheritedPreset: inheritAvailable
      ? await readParentPresetSummary(ctx, {
          chatroomId: parent._id,
          scope: { teamId: parentTeamKind, machineId },
          requestedBy: args.requestedBy,
        })
      : null,
    presets: rows.map((row) => ({ presetId: row._id, name: row.name })),
  };
}

// ─── Preview ─────────────────────────────────────────────────────────────────

/**
 * One preview slot. Only team membership and a custom-agent snapshot are
 * decided here; harness and model availability fail at apply.
 */
// fallow-ignore-next-line complexity
async function describePreviewSlot(
  ctx: QueryCtx,
  args: {
    chatroomId: ChatroomId;
    scope: PresetScope;
    entry: AgentModelPresetEntry;
    roleIndex: ReadonlyMap<string, string>;
    requestedBy: Id<'users'>;
    machine: Doc<'chatroom_machines'>;
    availability: HarnessAvailability;
  }
): Promise<AgentModelPresetPreviewSlot> {
  const canonicalRole = args.roleIndex.get(args.entry.role.trim().toLowerCase());
  if (!canonicalRole) {
    return {
      role: args.entry.role,
      entry: args.entry,
      previous: null,
      kind: 'failed',
      reason: presetReason(
        'role_not_in_team',
        `Role "${args.entry.role}" is not part of the active team`
      ),
    };
  }
  const target = await buildAgentConfigTarget(ctx, {
    chatroomId: args.chatroomId,
    teamStructureId: args.scope.teamStructureId,
    teamId: args.scope.teamId,
    role: canonicalRole,
    workspace: args.scope.workspace,
  });
  const previous = target.previous
    ? { agentHarness: target.previous.agentHarness, model: target.previous.model }
    : null;
  const entry = { ...args.entry, role: canonicalRole };
  if (target.previous && target.previous.agentType !== 'remote') {
    return {
      role: canonicalRole,
      entry,
      previous,
      kind: 'failed',
      reason: presetReason(
        'custom_agent',
        'This role runs a custom agent and cannot be reconfigured'
      ),
    };
  }
  const saved = await resolveSavedWorkspaceAgentConfig(ctx, {
    target,
    requestedBy: args.requestedBy,
    machine: args.machine,
    availability: args.availability,
  });
  if (saved.usable && target.previous) {
    const same =
      target.previous.agentHarness === entry.agentHarness &&
      target.previous.model.trim() === entry.model.trim();
    return { role: canonicalRole, entry, previous, kind: same ? 'unchanged' : 'change' };
  }
  return { role: canonicalRole, entry, previous, kind: 'configure' };
}

// fallow-ignore-next-line complexity
export async function getAgentModelPresetApplyPlan(
  ctx: QueryCtx,
  args: {
    chatroomId: ChatroomId;
    workspaceId: WorkspaceId;
    presetId: PresetId;
    requestedBy: Id<'users'>;
  }
): Promise<AgentModelPresetPreviewResult> {
  const resolved = await resolvePresetScope(ctx, args);
  if (!resolved.ok) {
    return {
      activeTeam: null,
      preset: null,
      workspace: null,
      slots: [],
      ...(resolved.kind === 'unavailable' ? { unavailable: resolved.reason } : {}),
    };
  }
  const { scope } = resolved;
  const machines = await loadWorkspaceMachines(ctx, [scope.workspace]);
  const labels = buildWorkspaceLabelMap([scope.workspace], machines);
  const workspace = {
    workspaceId: scope.workspace._id,
    workspaceLabel: labels.get(scope.workspace._id) ?? scope.workspace.workingDir,
  };

  const preset = await ctx.db.get('chatroom_agentModelPresets', args.presetId);
  if (
    !presetFitsScope(
      preset,
      { teamId: scope.teamId, machineId: scope.machine.machineId },
      args.requestedBy
    )
  ) {
    return { activeTeam: scope.activeTeam, preset: null, workspace, slots: [] };
  }

  const roleIndex = new Map(
    remoteRoles(scope).map((member) => [member.role.trim().toLowerCase(), member.role] as const)
  );
  const availability: HarnessAvailability = {
    harnesses: await readMachineAvailableHarnesses(ctx, scope.machine.machineId),
  };
  const slots: AgentModelPresetPreviewSlot[] = [];
  for (const entry of preset.entries) {
    slots.push(
      await describePreviewSlot(ctx, {
        chatroomId: args.chatroomId,
        scope,
        entry,
        roleIndex,
        requestedBy: args.requestedBy,
        machine: scope.machine,
        availability,
      })
    );
  }

  return {
    activeTeam: scope.activeTeam,
    preset: { presetId: preset._id, name: preset.name, updatedAt: preset.updatedAt },
    workspace,
    slots,
  };
}

// ─── Editor seeds ────────────────────────────────────────────────────────────

function completeSeedPair(
  source: { agentHarness: AgentHarness; model: string } | null | undefined
): { agentHarness: AgentHarness | ''; model: string } {
  if (!source?.agentHarness || !source.model?.trim()) {
    return { agentHarness: '', model: '' };
  }
  return { agentHarness: source.agentHarness, model: source.model };
}

// fallow-ignore-next-line complexity
async function buildEditorSeeds(
  ctx: QueryCtx,
  args: {
    chatroomId: ChatroomId;
    scope: PresetScope;
    presetRow: PresetRow | null;
    seedFromCurrent: boolean;
  }
): Promise<AgentModelPresetEditorSeedRow[]> {
  const entryByRoleKey = new Map(
    (args.presetRow?.entries ?? []).map(
      (entry) => [entry.role.trim().toLowerCase(), entry] as const
    )
  );
  const useStoredEntries = args.presetRow !== null && !args.seedFromCurrent;
  const seeds: AgentModelPresetEditorSeedRow[] = [];
  for (const member of remoteRoles(args.scope)) {
    const snapshot = await savedSnapshot(ctx, args.scope, {
      chatroomId: args.chatroomId,
      role: member.role,
    });
    const agentType: AgentType =
      snapshot !== null && snapshot.agentType !== 'remote' ? 'custom' : 'remote';
    const source =
      agentType === 'custom'
        ? null
        : useStoredEntries
          ? (entryByRoleKey.get(member.role.trim().toLowerCase()) ?? null)
          : snapshot;
    seeds.push({
      role: member.role,
      agentType,
      ...completeSeedPair(source),
      optional: member.optional,
    });
  }
  return seeds;
}

// fallow-ignore-next-line complexity
export async function getAgentModelPresetEditorSeeds(
  ctx: QueryCtx,
  args: {
    chatroomId: ChatroomId;
    workspaceId: WorkspaceId;
    presetId?: PresetId | undefined;
    /** true: edit mode seeds the live configuration instead of stored entries. */
    seedFromCurrent?: boolean | undefined;
    requestedBy: Id<'users'>;
  }
): Promise<AgentModelPresetEditorSeedsResult> {
  const resolved = await resolvePresetScope(ctx, args);
  if (!resolved.ok) {
    return {
      machineId: null,
      preset: null,
      seeds: [],
      unavailable: unavailableScopeReason(resolved),
    };
  }
  const { scope } = resolved;

  let presetRow: PresetRow | null = null;
  if (args.presetId !== undefined) {
    const row = await ctx.db.get('chatroom_agentModelPresets', args.presetId);
    if (
      !presetFitsScope(
        row,
        { teamId: scope.teamId, machineId: scope.machine.machineId },
        args.requestedBy
      )
    ) {
      return {
        machineId: null,
        preset: null,
        seeds: [],
        unavailable: presetReason('preset_not_found', 'This preset is no longer available.'),
      };
    }
    presetRow = row;
  }

  return {
    machineId: scope.machine.machineId,
    preset: presetRow
      ? { presetId: presetRow._id, name: presetRow.name, updatedAt: presetRow.updatedAt }
      : null,
    seeds: await buildEditorSeeds(ctx, {
      chatroomId: args.chatroomId,
      scope,
      presetRow,
      seedFromCurrent: args.seedFromCurrent === true,
    }),
  };
}

// ─── Write ───────────────────────────────────────────────────────────────────

async function findPresetByNameKey(
  ctx: MutationCtx,
  args: { requestedBy: Id<'users'>; scope: PresetScope; nameKey: string }
): Promise<PresetRow | null> {
  return (
    (await ctx.db
      .query('chatroom_agentModelPresets')
      .withIndex('by_user_machine_team_nameKey', (q) =>
        q
          .eq('userId', args.requestedBy)
          .eq('machineId', args.scope.machine.machineId)
          .eq('teamId', args.scope.teamId)
          .eq('nameKey', args.nameKey)
      )
      .first()) ?? null
  );
}

async function assertPresetCapacity(
  ctx: MutationCtx,
  args: { requestedBy: Id<'users'>; scope: PresetScope }
): Promise<WriteAgentModelPresetResult | null> {
  const rows = await readPresetsInScope(ctx, args.scope, args.requestedBy);
  if (rows.length < AGENT_MODEL_PRESET_LIMIT) return null;
  return {
    outcome: 'limit_reached',
    message: `You have ${AGENT_MODEL_PRESET_LIMIT} presets for this machine and team. Delete one before you save a new preset.`,
    limit: AGENT_MODEL_PRESET_LIMIT,
  };
}

const STALE_PRESET_MESSAGE =
  'This preset changed since you opened the editor. Close the editor and open the preset again.';

type ExplicitEntriesValidation =
  { ok: true; entries: AgentModelPresetEntry[] } | { ok: false; message: string };

// fallow-ignore-next-line complexity
async function validateExplicitEntries(
  ctx: MutationCtx,
  args: {
    chatroomId: ChatroomId;
    scope: PresetScope;
    entries: readonly AgentModelPresetEntryInput[];
  }
): Promise<ExplicitEntriesValidation> {
  if (args.entries.length === 0) {
    return { ok: false, message: 'Select a harness and model for at least one agent.' };
  }
  const roles = remoteRoles(args.scope);
  const canonicalByKey = new Map(
    roles.map((member) => [member.role.trim().toLowerCase(), member.role] as const)
  );
  const availableHarnesses = await readMachineAvailableHarnesses(ctx, args.scope.machine.machineId);
  const entryByRoleKey = new Map<string, AgentModelPresetEntry>();
  for (const entry of args.entries) {
    const roleKey = entry.role.trim().toLowerCase();
    const canonicalRole = canonicalByKey.get(roleKey);
    if (!canonicalRole) {
      return { ok: false, message: `Role "${entry.role.trim()}" is not part of the active team.` };
    }
    if (entryByRoleKey.has(roleKey)) {
      return { ok: false, message: `Role "${canonicalRole}" is listed more than once.` };
    }
    if (!isAgentHarness(entry.agentHarness)) {
      return { ok: false, message: `Unknown agent harness '${entry.agentHarness}'.` };
    }
    if (!availableHarnesses.includes(entry.agentHarness)) {
      return {
        ok: false,
        message: `Agent harness '${entry.agentHarness}' is not available on this machine.`,
      };
    }
    const model = entry.model.trim();
    if (!model) {
      return { ok: false, message: `Select a model for ${canonicalRole}.` };
    }
    const snapshot = await savedSnapshot(ctx, args.scope, {
      chatroomId: args.chatroomId,
      role: canonicalRole,
    });
    if (snapshot !== null && snapshot.agentType !== 'remote') {
      return {
        ok: false,
        message: `Role "${canonicalRole}" runs a custom agent and cannot be included in a preset.`,
      };
    }
    // Store the trimmed model: boundary normalisation, as apply trims it too.
    entryByRoleKey.set(roleKey, {
      role: canonicalRole,
      agentHarness: entry.agentHarness,
      model,
    });
  }
  const entries: AgentModelPresetEntry[] = [];
  for (const member of roles) {
    const entry = entryByRoleKey.get(member.role.trim().toLowerCase());
    if (entry) entries.push(entry);
  }
  return { ok: true, entries };
}

async function repointPresetSelections(
  ctx: MutationCtx,
  args: { replacedId: PresetId; replacementId: PresetId; now: number }
): Promise<void> {
  const selections = await ctx.db
    .query('chatroom_agentModelPresetSelections')
    .withIndex('by_presetId', (q) => q.eq('presetId', args.replacedId))
    .take(AGENT_MODEL_PRESET_SELECTION_CLEANUP_LIMIT);
  for (const selection of selections) {
    await ctx.db.patch('chatroom_agentModelPresetSelections', selection._id, {
      presetId: args.replacementId,
      updatedAt: args.now,
    });
  }
}

async function storePreset(
  ctx: MutationCtx,
  args: {
    requestedBy: Id<'users'>;
    scope: PresetScope;
    name: string;
    nameKey: string;
    entries: AgentModelPresetEntry[];
    existing: PresetRow | null;
    now: number;
  }
): Promise<PresetId> {
  const now = args.now;
  let presetId: PresetId;
  if (args.existing) {
    await ctx.db.patch('chatroom_agentModelPresets', args.existing._id, {
      name: args.name,
      nameKey: args.nameKey,
      entries: args.entries,
      updatedAt: Math.max(now, args.existing.updatedAt + 1),
    });
    presetId = args.existing._id;
  } else {
    presetId = await ctx.db.insert('chatroom_agentModelPresets', {
      userId: args.requestedBy,
      machineId: args.scope.machine.machineId,
      teamId: args.scope.teamId,
      name: args.name,
      nameKey: args.nameKey,
      entries: args.entries,
      createdAt: now,
      updatedAt: now,
    });
  }
  return presetId;
}

// fallow-ignore-next-line complexity
export async function writeAgentModelPreset(
  ctx: MutationCtx,
  args: {
    chatroomId: ChatroomId;
    workspaceId: WorkspaceId;
    name: string;
    entries?: readonly AgentModelPresetEntryInput[] | undefined;
    edit?: AgentModelPresetEditTarget | undefined;
    requestedBy: Id<'users'>;
  }
): Promise<WriteAgentModelPresetResult> {
  if (!isAgentModelPresetNameValid(args.name)) {
    return {
      outcome: 'invalid_name',
      message: `Use a name between 1 and ${AGENT_MODEL_PRESET_NAME_MAX_LENGTH} characters.`,
      limits: AGENT_MODEL_PRESET_LIMITS,
    };
  }
  const resolved = await resolvePresetScope(ctx, args);
  if (!resolved.ok) {
    return { outcome: 'unavailable', reason: unavailableScopeReason(resolved) };
  }
  const { scope } = resolved;

  if (args.edit && args.entries === undefined) {
    return { outcome: 'invalid_entries', message: 'Saving an edit needs the entry list.' };
  }
  let editRow: PresetRow | null = null;
  if (args.edit) {
    const row = await ctx.db.get('chatroom_agentModelPresets', args.edit.presetId);
    if (
      !presetFitsScope(
        row,
        { teamId: scope.teamId, machineId: scope.machine.machineId },
        args.requestedBy
      ) ||
      row.updatedAt !== args.edit.expectedUpdatedAt
    ) {
      return { outcome: 'stale_preset', message: STALE_PRESET_MESSAGE };
    }
    editRow = row;
  }

  let entries: AgentModelPresetEntry[];
  if (args.entries !== undefined) {
    const validated = await validateExplicitEntries(ctx, {
      chatroomId: args.chatroomId,
      scope,
      entries: args.entries,
    });
    if (!validated.ok) return { outcome: 'invalid_entries', message: validated.message };
    entries = validated.entries;
  } else {
    entries = await collectEntries(ctx, scope, args.chatroomId);
    if (entries.length === 0) {
      return {
        outcome: 'no_configuration',
        message: 'No agent on this workspace has a saved harness and model.',
      };
    }
  }

  const name = normalizeAgentModelPresetName(args.name);
  const nameKey = agentModelPresetNameKey(args.name);
  const nameHolder = await findPresetByNameKey(ctx, {
    requestedBy: args.requestedBy,
    scope,
    nameKey,
  });

  const now = Date.now();
  let target: PresetRow | null;
  let replaced = false;
  if (editRow) {
    target = editRow;
    if (nameHolder && nameHolder._id !== editRow._id) {
      await repointPresetSelections(ctx, {
        replacedId: nameHolder._id,
        replacementId: editRow._id,
        now,
      });
      await ctx.db.delete('chatroom_agentModelPresets', nameHolder._id);
      replaced = true;
    }
  } else {
    target = nameHolder;
    replaced = nameHolder !== null;
    if (!target) {
      const rejected = await assertPresetCapacity(ctx, { requestedBy: args.requestedBy, scope });
      if (rejected) return rejected;
    }
  }

  const presetId = await storePreset(ctx, {
    requestedBy: args.requestedBy,
    scope,
    name,
    nameKey,
    entries,
    existing: target,
    now,
  });
  if (!editRow) {
    await upsertPresetSelection(ctx, {
      chatroomId: args.chatroomId,
      userId: args.requestedBy,
      presetId,
      now,
    });
  }
  return { outcome: 'saved', presetId, name, replaced };
}

// ─── Delete ──────────────────────────────────────────────────────────────────

/** Delete selection rows. The caller bounds the row count with `take()`. */
async function deleteSelectionRows(
  ctx: MutationCtx,
  selections: readonly SelectionRow[]
): Promise<void> {
  for (const selection of selections) {
    await ctx.db.delete('chatroom_agentModelPresetSelections', selection._id);
  }
}

export async function deleteAgentModelPreset(
  ctx: MutationCtx,
  args: { presetId: PresetId; requestedBy: Id<'users'> }
): Promise<DeleteAgentModelPresetResult> {
  const preset = await ctx.db.get('chatroom_agentModelPresets', args.presetId);
  if (!preset || preset.userId !== args.requestedBy) return { outcome: 'not_found' };

  const selections = await ctx.db
    .query('chatroom_agentModelPresetSelections')
    .withIndex('by_presetId', (q) => q.eq('presetId', args.presetId))
    .take(AGENT_MODEL_PRESET_SELECTION_CLEANUP_LIMIT);
  await deleteSelectionRows(ctx, selections);
  await ctx.db.delete('chatroom_agentModelPresets', args.presetId);
  return { outcome: 'deleted' };
}

// ─── Shared writer ───────────────────────────────────────────────────────────

/** One selection row per chatroom; a stale duplicate is replaced in place. */
export async function upsertPresetSelection(
  ctx: MutationCtx,
  input: { chatroomId: ChatroomId; userId: Id<'users'>; presetId: PresetId; now: number }
): Promise<void> {
  const existing = await readSelection(ctx, input.chatroomId);
  if (existing) {
    await ctx.db.patch('chatroom_agentModelPresetSelections', existing._id, {
      userId: input.userId,
      presetId: input.presetId,
      updatedAt: input.now,
    });
    return;
  }
  await ctx.db.insert('chatroom_agentModelPresetSelections', {
    chatroomId: input.chatroomId,
    userId: input.userId,
    presetId: input.presetId,
    updatedAt: input.now,
  });
}

/**
 * Copy one chatroom's active preset selection to another chatroom.
 *
 * The copy keeps the parent row's `presetId` and `userId` and stamps the
 * create time as `updatedAt`. A source with no selection copies nothing.
 */
export async function copyPresetSelection(
  ctx: MutationCtx,
  input: { sourceChatroomId: ChatroomId; chatroomId: ChatroomId; now: number }
): Promise<void> {
  const source = await readSelection(ctx, input.sourceChatroomId);
  if (source === null) return;
  await upsertPresetSelection(ctx, {
    chatroomId: input.chatroomId,
    userId: source.userId,
    presetId: source.presetId,
    now: input.now,
  });
}

/** Remove every preset selection row for one chatroom. Bounded fan-out. */
export async function deletePresetSelectionsForChatroom(
  ctx: MutationCtx,
  chatroomId: ChatroomId
): Promise<void> {
  const selections = await ctx.db
    .query('chatroom_agentModelPresetSelections')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
    .take(AGENT_MODEL_PRESET_SELECTION_CLEANUP_LIMIT);
  await deleteSelectionRows(ctx, selections);
}
