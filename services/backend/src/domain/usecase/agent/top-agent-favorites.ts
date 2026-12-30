/**
 * Reviewed favourites plan and apply for the Apply Top Favourites button
 * (save-or-restart per row).
 *
 * The plan returns the named workspace's real top candidates, including
 * invalid ones, so apply can return the validator's reason; an inactive or
 * unavailable workspace is reported instead of thrown. The plan does not
 * read queued-command liveness: it never hides a candidate for liveness.
 * `applyTopAgentFavorites` checks the team-switch stop, so a conditional
 * start request waits for an outstanding switch.
 * Preview and confirmation both use `resolveWorkspaceAgentConfig`, so they
 * cannot drift apart. The top entry is the only favourite ever used.
 */

import { readTopFavouriteForRole } from './agent-favourite-read';
import {
  AGENT_OPERATION_BUDGET,
  assertPairBudget,
  operationLimitError,
  takeWithinLimit,
} from './agent-operation-limits';
import { buildWorkspaceLabelMap, loadWorkspaceMachines } from './agent-workspace-labels';
import {
  applyAgentConfig,
  TEAM_STOP_PENDING_MESSAGE,
  type ApplyAgentConfigResult,
} from './apply-agent-config';
import { availabilityFor, type HarnessAvailability } from './assert-agent-harness-available';
import { buildAgentConfigTarget } from './resolve-agent-config-target';
import {
  resolveSavedWorkspaceAgentConfig,
  resolveWorkspaceAgentConfig,
  validateProposedWorkspaceAgentConfig,
  type AgentConfigReason,
  type FavoriteConfig,
  type SavedWorkspaceConfig,
} from './resolve-workspace-agent-config';
import { findTeamSwitchStop } from './team-switch-stop';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { isActiveWorkspace } from '../../entities/workspace';
import {
  resolveActiveTeam,
  toAssignmentToken,
  type AssignmentToken,
} from '../team/active-team-structure';

type DbCtx = QueryCtx | MutationCtx;
type ChatroomId = Id<'chatroom_rooms'>;
type WorkspaceId = Id<'chatroom_workspaces'>;

// ─── Shared contracts ────────────────────────────────────────────────────────

export type FavoriteSlot = { workspaceId: WorkspaceId; workspaceLabel: string; role: string };

export type FavoriteOffer = FavoriteSlot & {
  kind: 'candidate';
  favourite: FavoriteConfig;
  previous: FavoriteConfig | null;
  expectedRequestId: string | null;
  reason?: AgentConfigReason | undefined;
};

export type FavoritePlanArgs = { chatroomId: ChatroomId; workspaceId: WorkspaceId };

export type FavoritePlan = {
  activeTeam: AssignmentToken | null;
  workspaceCount: number;
  offers: FavoriteOffer[];
  /** The workspace cannot be planned (inactive or unavailable). */
  unavailable?: AgentConfigReason | undefined;
};

export type ReviewedFavorite = {
  role: string;
  workspaceId: WorkspaceId;
  favourite: FavoriteConfig;
  expectedRequestId: string | null;
};

export type ApplyTopAgentFavoritesArgs = { chatroomId: ChatroomId; workspaceId: WorkspaceId } & {
  expectedTeam: AssignmentToken;
  reviewed: ReviewedFavorite[];
};

export type FavoriteApplyResult =
  | { outcome: 'stale_team'; activeTeam: AssignmentToken | null }
  | {
      outcome: 'complete';
      appliedCount: number;
      slots: (FavoriteSlot &
        (
          | { outcome: 'unchanged' | 'saved' | 'requested' }
          | { outcome: 'failed'; reason: AgentConfigReason }
        ))[];
    };

// ─── Plan ────────────────────────────────────────────────────────────────────

/**
 * Read-only plan. Returns the named active workspace's real top candidates,
 * including invalid ones, so apply can return the validator's reason; an
 * inactive or unavailable workspace is reported instead of thrown.
 */
// fallow-ignore-next-line complexity
export async function getAgentFavoritePlan(
  ctx: QueryCtx,
  args: FavoritePlanArgs & { requestedBy: Id<'users'> }
): Promise<FavoritePlan> {
  const resolved = await resolveActiveTeam(ctx, args.chatroomId);
  if (!resolved) return { activeTeam: null, workspaceCount: 0, offers: [] };
  const { active, structure } = resolved;

  const workspaces = await loadActiveWorkspaces(ctx, args.chatroomId);
  const scoped = workspaces.filter((workspace) => workspace._id === args.workspaceId);
  if (scoped.length === 0) {
    return {
      activeTeam: toAssignmentToken(active),
      workspaceCount: scoped.length,
      offers: [],
      unavailable: {
        code: 'inactive_workspace',
        message: 'The requested workspace is not active in this chatroom',
      },
    };
  }
  // An oversize room is an expected typed outcome, before any read of pairs.
  assertPairBudget(
    scoped.length,
    structure.roles.filter((entry) => entry.role.trim().toLowerCase() !== 'user').length
  );

  const machines = await loadWorkspaceMachines(ctx, scoped);
  const labels = buildWorkspaceLabelMap(scoped, machines);
  const availability = new Map<string, HarnessAvailability>();
  const offers: FavoriteOffer[] = [];
  for (const workspace of scoped) {
    const machine = machines.get(workspace.machineId);
    if (!machine || machine.userId !== args.requestedBy) {
      return {
        activeTeam: toAssignmentToken(active),
        workspaceCount: scoped.length,
        offers: [],
        unavailable: {
          code: 'workspace_machine_unavailable',
          message: `Machine ${workspace.machineId} is not registered to this user`,
        },
      };
    }
    const harnesses = await availabilityFor(ctx, workspace.machineId, availability);
    for (const role of structure.roles) {
      if (role.role.trim().toLowerCase() === 'user') continue;
      const favourite = await readTopFavouriteForRole(ctx, {
        userId: args.requestedBy,
        machineId: workspace.machineId,
        teamId: structure.teamId,
        role: role.role,
      });
      if (!favourite) continue;

      const target = await buildAgentConfigTarget(ctx, {
        chatroomId: args.chatroomId,
        teamStructureId: active.teamStructureId,
        teamId: structure.teamId,
        role: role.role,
        workspace,
      });
      // Validation is skipped here, so `proposed` is null and the plan keeps
      // the real top candidate; apply returns the validator's reason.
      const { saved } = await resolveWorkspaceAgentConfig(ctx, {
        target,
        favourite: null,
        requestedBy: args.requestedBy,
        machine,
        availability: harnesses,
      });

      const slot = {
        workspaceId: workspace._id,
        workspaceLabel: labels.get(workspace._id) ?? workspace.workingDir,
        role: role.role,
      };
      offers.push({
        ...slot,
        kind: 'candidate',
        favourite,
        previous: saved.usable ? previousConfig(saved) : rawPrevious(target),
        expectedRequestId: target.previous?.requestId ?? null,
        ...(saved.usable ? {} : { reason: saved.reason }),
      });
    }
  }

  return {
    activeTeam: toAssignmentToken(active),
    workspaceCount: scoped.length,
    offers,
  };
}

// ─── Apply ───────────────────────────────────────────────────────────────────

interface PlannedWrite {
  reviewed: ReviewedFavorite;
  canonicalRole: string;
  workspace: Doc<'chatroom_workspaces'>;
  machine: Doc<'chatroom_machines'>;
  favourite: FavoriteConfig;
  proposed: Extract<
    Awaited<ReturnType<typeof validateProposedWorkspaceAgentConfig>>,
    { usable: true }
  >;
  target: Awaited<ReturnType<typeof buildAgentConfigTarget>>;
}

/**
 * Re-resolve every reviewed slot, decide expected failures in a read-only
 * preflight, then write only the valid rows. Unexpected write errors are not
 * caught: the batch rolls back.
 */
// fallow-ignore-next-line complexity
export async function applyTopAgentFavorites(
  ctx: MutationCtx,
  args: ApplyTopAgentFavoritesArgs & { requestedBy: Id<'users'> }
): Promise<FavoriteApplyResult> {
  assertReviewedBudget(args.reviewed);

  const resolved = await resolveActiveTeam(ctx, args.chatroomId);
  const active = resolved?.active ?? null;
  const currentToken = toAssignmentToken(active);
  if (
    !resolved ||
    !active ||
    currentToken?.teamStructureId !== args.expectedTeam.teamStructureId ||
    currentToken?.updatedAt !== args.expectedTeam.updatedAt
  ) {
    return { outcome: 'stale_team', activeTeam: currentToken };
  }
  const structure = resolved.structure;
  // One normalized remote role set for preview and confirm. The reserved human
  // `user` role is never a remote lifecycle target, including for imported
  // custom teams whose persisted roles may contain it.
  const roleIndex = new Map(
    structure.roles
      .map((entry, index) => [entry.role.trim().toLowerCase(), { entry, index }] as const)
      .filter(([role]) => role !== 'user')
  );
  const workspaces = await loadActiveWorkspaces(ctx, args.chatroomId);
  const workspaceById = new Map(workspaces.map((workspace) => [workspace._id, workspace]));
  const machines = await loadWorkspaceMachines(ctx, workspaces);
  const labels = buildWorkspaceLabelMap(workspaces, machines);
  const availability = new Map<string, HarnessAvailability>();
  const stopPending = (await findTeamSwitchStop(ctx, { chatroomId: args.chatroomId })) !== null;

  const results: {
    slot: FavoriteSlot;
    order: { workspace: number; role: number; input: number };
    outcome: 'unchanged' | 'saved' | 'requested' | 'failed';
    reason?: AgentConfigReason | undefined;
  }[] = [];
  const writes: PlannedWrite[] = [];
  const workspaceOrder = new Map(workspaces.map((workspace, index) => [workspace._id, index]));

  for (const [input, reviewed] of args.reviewed.entries()) {
    const workspace = workspaceById.get(reviewed.workspaceId);
    const slot: FavoriteSlot = {
      workspaceId: reviewed.workspaceId,
      workspaceLabel: labels.get(reviewed.workspaceId) ?? reviewed.workspaceId,
      role: reviewed.role,
    };
    const order = {
      workspace: workspaceOrder.get(reviewed.workspaceId) ?? Number.MAX_SAFE_INTEGER,
      role: roleIndex.get(reviewed.role.trim().toLowerCase())?.index ?? Number.MAX_SAFE_INTEGER,
      input,
    };
    const fail = (reason: AgentConfigReason) =>
      results.push({ slot, order, outcome: 'failed', reason });

    if (!workspace || reviewed.workspaceId !== args.workspaceId) {
      fail(reason('inactive_workspace', 'Workspace is not active in this chatroom'));
      continue;
    }
    const member = roleIndex.get(reviewed.role.trim().toLowerCase());
    if (!member) {
      fail(reason('role_not_in_team', `Role "${reviewed.role}" is not part of the active team`));
      continue;
    }
    const canonicalRole = member.entry.role;
    const machine = machines.get(workspace.machineId);
    if (!machine || machine.userId !== args.requestedBy) {
      fail(reason('workspace_machine_unavailable', 'The workspace machine is not available'));
      continue;
    }
    const harnesses = await availabilityFor(ctx, workspace.machineId, availability);
    const target = await buildAgentConfigTarget(ctx, {
      chatroomId: args.chatroomId,
      teamStructureId: active.teamStructureId,
      teamId: structure.teamId,
      role: canonicalRole,
      workspace,
    });

    const current = await readTopFavouriteForRole(ctx, {
      userId: args.requestedBy,
      machineId: workspace.machineId,
      teamId: structure.teamId,
      role: canonicalRole,
    });
    if (!current || !sameFavourite(current, reviewed.favourite)) {
      fail(reason('favourite_changed', 'The top favourite changed; review it again'));
      continue;
    }
    const proposed = await validateProposedWorkspaceAgentConfig(ctx, {
      target,
      proposed: reviewed.favourite,
      requestedBy: args.requestedBy,
      machine,
      availability: harnesses,
    });
    if (!proposed.usable) {
      fail(proposed.reason);
      continue;
    }
    const saved = await resolveSavedWorkspaceAgentConfig(ctx, {
      target,
      requestedBy: args.requestedBy,
      machine,
      availability: harnesses,
    });
    // An already-valid configuration equal to the approved favourite is the one
    // exception to a revision conflict: it is simply unchanged.
    if (saved.usable && sameConfig(saved, reviewed.favourite)) {
      results.push({ slot, order, outcome: 'unchanged' });
      continue;
    }
    if ((target.previous?.requestId ?? null) !== reviewed.expectedRequestId) {
      fail(reason('configuration_changed', 'The saved configuration changed; review it again'));
      continue;
    }
    if (target.previous && target.previous.agentType !== 'remote') {
      fail(reason('custom_agent', 'This role runs a custom agent and cannot be reconfigured'));
      continue;
    }
    if (target.previous && stopPending) {
      // A changed saved configuration appends a start request, which is a
      // launch and waits for the team-switch stop.
      fail(reason('team_stop_pending', TEAM_STOP_PENDING_MESSAGE));
      continue;
    }
    writes.push({
      reviewed,
      canonicalRole,
      workspace,
      machine,
      favourite: reviewed.favourite,
      proposed,
      target,
    });
    results.push({ slot, order, outcome: 'saved', reason: undefined });
  }

  // Writes happen only after every reviewed slot passed the read-only preflight.
  let appliedCount = 0;
  const outcomes = new Map<string, ApplyAgentConfigResult['outcome']>();
  for (const write of writes) {
    const outcome = await writeAppliedConfig(ctx, write, args.requestedBy);
    if (outcome !== 'unchanged') appliedCount += 1;
    outcomes.set(slotKey(write.workspace._id, write.canonicalRole), outcome);
  }
  for (const result of results) {
    if (result.outcome !== 'saved' || result.reason !== undefined) continue;
    const outcome = outcomes.get(slotKey(result.slot.workspaceId, result.slot.role));
    if (outcome === 'requested') result.outcome = 'requested';
  }

  results.sort(
    (a, b) =>
      a.order.workspace - b.order.workspace ||
      a.order.role - b.order.role ||
      a.order.input - b.order.input
  );
  return {
    outcome: 'complete',
    appliedCount,
    slots: results.map(({ slot, outcome, reason: failure }) =>
      outcome === 'failed'
        ? { ...slot, outcome, reason: failure ?? reason('favourite_invalid', 'Unable to apply') }
        : { ...slot, outcome }
    ),
  };
}

function slotKey(workspaceId: WorkspaceId, role: string): string {
  return `${workspaceId}:${role.trim().toLowerCase()}`;
}

async function writeAppliedConfig(
  ctx: MutationCtx,
  write: PlannedWrite,
  requestedBy: Id<'users'>
): Promise<ApplyAgentConfigResult['outcome']> {
  const result = await applyAgentConfig(ctx, {
    target: write.target,
    chatroomId: write.target.chatroomId,
    agentHarness: write.proposed.effective.agentHarness,
    model: write.proposed.effective.model,
    requestedBy,
    machine: write.machine,
    plan: { machine: write.machine, effective: write.proposed.effective },
  });
  return result.outcome;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function assertReviewedBudget(reviewed: readonly ReviewedFavorite[]): void {
  if (reviewed.length > AGENT_OPERATION_BUDGET.pairs) {
    throw operationLimitError('reviewed favourite slot');
  }
  const seen = new Set<string>();
  for (const slot of reviewed) {
    const key = `${slot.workspaceId}:${slot.role.trim().toLowerCase()}`;
    if (seen.has(key)) throw new Error('Duplicate reviewed favourite slot');
    seen.add(key);
  }
}

async function loadActiveWorkspaces(
  ctx: DbCtx,
  chatroomId: ChatroomId
): Promise<Doc<'chatroom_workspaces'>[]> {
  const rows = await takeWithinLimit(
    ctx.db
      .query('chatroom_workspaces')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId)),
    AGENT_OPERATION_BUDGET.workspaces,
    'workspace'
  );
  return rows
    .filter((workspace) => isActiveWorkspace(workspace.removedAt))
    .sort((a, b) => a.registeredAt - b.registeredAt);
}

function sameFavourite(a: FavoriteConfig, b: FavoriteConfig): boolean {
  return a.agentHarness === b.agentHarness && a.model.trim() === b.model.trim();
}

function sameConfig(
  saved: Extract<SavedWorkspaceConfig, { usable: true }>,
  favourite: FavoriteConfig
): boolean {
  const previous = saved.target.previous;
  return (
    previous !== null &&
    previous.agentHarness === favourite.agentHarness &&
    previous.model.trim() === favourite.model.trim()
  );
}

function previousConfig(saved: Extract<SavedWorkspaceConfig, { usable: true }>): FavoriteConfig {
  const previous = saved.target.previous;
  if (!previous) throw new Error('A usable saved configuration must have a snapshot');
  return { agentHarness: previous.agentHarness, model: previous.model };
}

function rawPrevious(target: {
  previous: Doc<'chatroom_agentLastSentLaunchRequests'> | null;
}): FavoriteConfig | null {
  return target.previous
    ? { agentHarness: target.previous.agentHarness, model: target.previous.model }
    : null;
}

function reason(code: AgentConfigReason['code'], message: string): AgentConfigReason {
  return { code, message };
}
