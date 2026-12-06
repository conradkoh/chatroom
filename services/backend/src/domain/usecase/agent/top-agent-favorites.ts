/**
 * Reviewed favourites plan and apply.
 *
 * The single server-side entry point for the favourite surfaces:
 *   - `mode: 'start'`  — the sidebar/dialog plan and its confirmation (save only)
 *   - `mode: 'wake'`   — the message-wake dialog plan (save through start mode)
 *   - `mode: 'apply'`  — the Apply Top Favourites button (save-or-restart per row)
 *
 * Start and wake modes read status and queued-command liveness. Apply mode
 * reads neither in the plan: it never hides a candidate for liveness.
 * `applyTopAgentFavorites` reads the status rows itself, to decide whether a
 * conditional restart would have to wait for an outstanding team-switch stop.
 * Both use `resolveWorkspaceAgentConfig`, so preview, confirmation and start
 * eligibility cannot drift apart. The top entry is the only favourite ever used.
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
  isTargetRunningFromRows,
  type ApplyAgentConfigResult,
} from './apply-agent-config';
import { resolveAgentHarnessAvailability } from './assert-agent-harness-available';
import { resolveMessageWakeTarget } from './message-wake-target';
import { buildAgentConfigTarget } from './resolve-agent-config-target';
import {
  resolveSavedWorkspaceAgentConfig,
  resolveWorkspaceAgentConfig,
  validateProposedWorkspaceAgentConfig,
  type AgentConfigReason,
  type FavoriteConfig,
  type HarnessAvailability,
  type ProposedWorkspaceConfig,
  type SavedWorkspaceConfig,
  readHarnessModels,
} from './resolve-workspace-agent-config';
import { saveAgentConfig } from './save-agent-config';
import { findTeamSwitchStop } from './team-switch-stop';
import { isSlotLiveOrStarting, loadLiveStartCommands } from './workspace-live-start';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { isRunnableRemoteTeamConfig } from '../../entities/agent-restart';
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
  kind: 'configure' | 'change' | 'candidate';
  favourite: FavoriteConfig;
  previous: FavoriteConfig | null;
  expectedRequestId: string | null;
  reason?: AgentConfigReason | undefined;
};

export type FavoriteApplyModeArgs = { mode: 'start' } | { mode: 'apply'; workspaceId: WorkspaceId };
export type FavoritePlanModeArgs = FavoriteApplyModeArgs | { mode: 'wake' };
export type FavoritePlanArgs = { chatroomId: ChatroomId } & FavoritePlanModeArgs;

export type FavoritePlan = {
  activeTeam: AssignmentToken | null;
  workspaceCount: number;
  offers: FavoriteOffer[];
  /** Apply mode only: the workspace cannot be planned (inactive or unavailable). */
  unavailable?: AgentConfigReason | undefined;
};

/**
 * Shared optional-role rule: optional roles are never initialised by start-all.
 * A configured optional role whose valid configuration differs is still offered
 * a `change`, which is why eligibility depends on `savedUsable`.
 */
function canOfferStart(input: { optional: boolean; savedUsable: boolean }): boolean {
  return !(input.optional && !input.savedUsable);
}

export type ReviewedFavorite = {
  role: string;
  workspaceId: WorkspaceId;
  favourite: FavoriteConfig;
  expectedRequestId: string | null;
};

export type ApplyTopAgentFavoritesArgs = { chatroomId: ChatroomId } & FavoriteApplyModeArgs & {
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
          | { outcome: 'unchanged' | 'saved' | 'restarted' }
          | { outcome: 'failed'; reason: AgentConfigReason }
        ))[];
    };

// ─── Plan ────────────────────────────────────────────────────────────────────

/**
 * Read-only plan. Start mode returns configure/change offers for permanent roles
 * (plus a change for an already-configured optional role) and skips any slot
 * already live or starting. Apply mode returns the named active workspace's
 * real top candidates, including invalid ones, so apply can return the
 * validator's reason; an inactive or unavailable workspace is reported instead
 * of thrown.
 */
// fallow-ignore-next-line complexity
export async function getAgentFavoritePlan(
  ctx: QueryCtx,
  args: FavoritePlanArgs & { requestedBy: Id<'users'> }
): Promise<FavoritePlan> {
  const resolved = await resolveActiveTeam(ctx, args.chatroomId);
  if (!resolved) return { activeTeam: null, workspaceCount: 0, offers: [] };
  const { active, structure } = resolved;
  assertModeWorkspaceCombo(args);

  const workspaces = await loadActiveWorkspaces(ctx, args.chatroomId);
  const reviewStart = args.mode !== 'apply';
  let wakeRoles: Set<string> | null = null;
  let scoped: Doc<'chatroom_workspaces'>[];
  if (args.mode === 'wake') {
    const wake = await resolveMessageWakeTarget(ctx, args.chatroomId);
    if (!wake || wake.roles.length === 0) {
      return { activeTeam: toAssignmentToken(active), workspaceCount: 0, offers: [] };
    }
    wakeRoles = new Set(wake.roles.map((role) => role.trim().toLowerCase()));
    scoped = workspaces.filter((workspace) => workspace._id === wake.workspace._id);
  } else {
    scoped =
      args.mode === 'apply'
        ? workspaces.filter((workspace) => workspace._id === args.workspaceId)
        : workspaces;
  }
  if (args.mode === 'apply' && scoped.length === 0) {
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
  // Both preview modes share the same workspace × remote-role budget.
  assertPairBudget(
    scoped.length,
    structure.roles.filter((entry) => entry.role.trim().toLowerCase() !== 'user').length
  );

  const machines = await loadWorkspaceMachines(ctx, scoped);
  const labels = buildWorkspaceLabelMap(scoped, machines);
  const availability = new Map<string, HarnessAvailability>();
  const harnessModelCache = new Map<string, string[] | null>();
  // Status rows only feed the start/wake liveness check. Apply mode is the
  // reactive subscription: reading them there would re-run the query on every
  // heartbeat patch for rows the plan never uses.
  const statusRows = reviewStart ? await readStatusRows(ctx, args.chatroomId) : [];
  const liveStarts = reviewStart
    ? await loadLiveStartCommands(ctx, {
        chatroomId: args.chatroomId,
        machineIds: [...new Set(scoped.map((workspace) => workspace.machineId))],
      })
    : null;
  const offers: FavoriteOffer[] = [];
  for (const workspace of scoped) {
    const machine = machines.get(workspace.machineId);
    if (!machine || machine.userId !== args.requestedBy) {
      if (args.mode === 'apply') {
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
      continue;
    }
    const harnesses = await availabilityFor(
      ctx,
      args.chatroomId,
      workspace.machineId,
      availability
    );
    for (const role of structure.roles) {
      if (role.role.trim().toLowerCase() === 'user') continue;
      if (wakeRoles && !wakeRoles.has(role.role.trim().toLowerCase())) continue;
      const favourite = await readTopFavouriteForRole(ctx, {
        userId: args.requestedBy,
        machineId: workspace.machineId,
        teamId: structure.teamId,
        role: role.role,
      });
      if (!favourite) continue;

      // Only start/wake plans validate the favourite. Apply mode discards the
      // validation result, so it must not read the large model catalogue.
      let harnessModels: string[] | null | undefined;
      if (reviewStart) {
        const key = `${workspace.machineId}\u0000${favourite.agentHarness}`;
        harnessModels = harnessModelCache.get(key);
        if (harnessModels === undefined) {
          harnessModels = await readHarnessModels(ctx, workspace.machineId, favourite.agentHarness);
          harnessModelCache.set(key, harnessModels);
        }
      }

      const target = await buildAgentConfigTarget(ctx, {
        chatroomId: args.chatroomId,
        teamStructureId: active.teamStructureId,
        teamId: structure.teamId,
        role: role.role,
        workspace,
      });
      const { proposed, saved } = await resolveWorkspaceAgentConfig(ctx, {
        target,
        favourite: reviewStart ? favourite : null,
        requestedBy: args.requestedBy,
        machine,
        availability: harnesses,
        harnessModels,
      });
      // Start offers exclude invalid favourites. Apply mode skips validation,
      // so `proposed` is null and the plan keeps the real top candidate.
      if (reviewStart && !proposed?.usable) continue;

      const slot = {
        workspaceId: workspace._id,
        workspaceLabel: labels.get(workspace._id) ?? workspace.workingDir,
        role: role.role,
      };
      if (
        reviewStart &&
        liveStarts &&
        isSlotLiveOrStarting({
          statusRows,
          liveStarts,
          role: role.role,
          workspaceId: workspace._id,
          machineId: workspace.machineId,
          workingDir: workspace.workingDir,
        })
      ) {
        continue;
      }

      if (args.mode === 'apply') {
        offers.push({
          ...slot,
          kind: 'candidate',
          favourite,
          previous: saved.usable ? previousConfig(saved) : rawPrevious(target),
          expectedRequestId: target.previous?.requestId ?? null,
          ...(saved.usable ? {} : { reason: saved.reason }),
        });
        continue;
      }

      if (saved.usable) {
        if (sameConfig(saved, favourite)) continue;
        offers.push({
          ...slot,
          kind: 'change',
          favourite,
          previous: previousConfig(saved),
          expectedRequestId: target.previous?.requestId ?? null,
        });
        continue;
      }
      // Optional roles are never initialised by start-all.
      if (!canOfferStart({ optional: role.optional, savedUsable: saved.usable })) continue;
      offers.push({
        ...slot,
        kind: 'configure',
        favourite,
        previous: rawPrevious(target),
        expectedRequestId: target.previous?.requestId ?? null,
        reason: saved.reason,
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
  proposed: Extract<ProposedWorkspaceConfig, { usable: true }>;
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
  assertModeWorkspaceCombo(args);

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
  const statusRows = await readStatusRows(ctx, args.chatroomId);
  const liveStarts =
    args.mode === 'start'
      ? await loadLiveStartCommands(ctx, {
          chatroomId: args.chatroomId,
          machineIds: [...new Set(workspaces.map((workspace) => workspace.machineId))],
        })
      : null;

  const results: {
    slot: FavoriteSlot;
    order: { workspace: number; role: number; input: number };
    outcome: 'unchanged' | 'saved' | 'restarted' | 'failed';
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

    if (!workspace || (args.mode === 'apply' && reviewed.workspaceId !== args.workspaceId)) {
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
    const harnesses = await availabilityFor(
      ctx,
      args.chatroomId,
      workspace.machineId,
      availability
    );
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
    // Start-all never initialises an optional role. Apply keeps its explicit
    // ability to configure an optional role when that surface chose it.
    if (
      args.mode === 'start' &&
      !canOfferStart({ optional: member.entry.optional, savedUsable: saved.usable })
    ) {
      fail(reason('no_saved_configuration', 'Optional roles are not configured by start-all'));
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
    if (args.mode === 'start') {
      if (stopPending) {
        fail(reason('team_stop_pending', 'A team switch is still stopping the previous agents'));
        continue;
      }
      if (
        liveStarts &&
        isSlotLiveOrStarting({
          statusRows,
          liveStarts,
          role: canonicalRole,
          workspaceId: workspace._id,
          machineId: target.machineId,
          workingDir: target.workingDir,
        })
      ) {
        fail(reason('already_online', 'The agent is already online or starting'));
        continue;
      }
    } else if (target.previous && isTargetRunningFromRows(statusRows, target)) {
      // A conditional restart is a launch and waits for the team-switch stop.
      // This is an expected per-slot failure: valid siblings still save.
      if (stopPending) {
        fail(reason('team_stop_pending', 'A team switch is still stopping the previous agents'));
        continue;
      }
      // The restart path reads the saved snapshot itself. An incomplete prior
      // snapshot would make it throw and roll back every sibling, so reject
      // this slot during the read-only preflight instead.
      if (
        !isRunnableRemoteTeamConfig({
          type: target.previous.agentType,
          machineId: target.previous.machineId,
          agentHarness: target.previous.agentHarness,
          model: target.previous.model,
          workingDir: target.previous.workingDir,
        })
      ) {
        fail(reason('incomplete_saved_configuration', 'Saved launch configuration is incomplete'));
        continue;
      }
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
    const outcome =
      args.mode === 'start'
        ? await writeSavedConfig(ctx, write, args.requestedBy)
        : await writeAppliedConfig(ctx, write, args.requestedBy);
    if (outcome !== 'unchanged') appliedCount += 1;
    outcomes.set(slotKey(write.workspace._id, write.canonicalRole), outcome);
  }
  for (const result of results) {
    if (result.outcome !== 'saved' || result.reason !== undefined) continue;
    const outcome = outcomes.get(slotKey(result.slot.workspaceId, result.slot.role));
    if (outcome === 'restarted') result.outcome = 'restarted';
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

async function writeSavedConfig(
  ctx: MutationCtx,
  write: PlannedWrite,
  requestedBy: Id<'users'>
): Promise<'saved'> {
  await saveAgentConfig(ctx, {
    chatroomId: write.target.chatroomId,
    workspaceId: write.workspace._id,
    role: write.canonicalRole,
    machineId: write.machine.machineId,
    agentHarness: write.proposed.effective.agentHarness,
    model: write.proposed.effective.model,
    workingDir: write.proposed.effective.workingDir,
    requestedBy,
    target: write.target,
  });
  return 'saved';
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

// fallow-ignore-next-line complexity
function assertModeWorkspaceCombo(args: FavoritePlanArgs): void {
  if (
    (args.mode === 'start' || args.mode === 'wake') &&
    'workspaceId' in args &&
    args.workspaceId !== undefined
  ) {
    const label = args.mode === 'wake' ? 'Wake' : 'Start';
    throw new Error(`${label} mode does not accept a workspace`);
  }
  if (args.mode === 'apply' && !args.workspaceId) {
    throw new Error('Apply mode requires a workspace');
  }
}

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

/**
 * Bounded status snapshot. The start/wake plan uses it for liveness;
 * `applyTopAgentFavorites` uses it for start-mode liveness and the apply-mode
 * restart preflight. The apply-mode plan does not read it.
 */
async function readStatusRows(
  ctx: DbCtx,
  chatroomId: ChatroomId
): Promise<Doc<'chatroom_agentRoleStatusReadModel'>[]> {
  return takeWithinLimit(
    ctx.db
      .query('chatroom_agentRoleStatusReadModel')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId)),
    AGENT_OPERATION_BUDGET.statusRows,
    'status row'
  );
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

// fallow-ignore-next-line complexity
async function availabilityFor(
  ctx: DbCtx,
  chatroomId: ChatroomId,
  machineId: string,
  cache: Map<string, HarnessAvailability>
): Promise<HarnessAvailability> {
  const cached = cache.get(machineId);
  if (cached) return cached;
  const availability = await resolveAgentHarnessAvailability(ctx, { chatroomId, machineId });
  const value = { harnesses: availability.harnesses };
  cache.set(machineId, value);
  return value;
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
