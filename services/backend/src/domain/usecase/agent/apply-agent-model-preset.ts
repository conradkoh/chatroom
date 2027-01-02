/**
 * Reviewed apply for one agent model preset.
 *
 * The confirming mutation re-resolves the team, the workspace, the preset and
 * every role, decides all expected failures in one read-only preflight, then
 * writes. It reuses `applyAgentConfig`, so an unchanged role gets no write, a
 * changed role is saved, and a changed saved role appends one start action.
 * The daemon decides no-op or restart from its local slot. There is no second
 * restart or stop path.
 */

import {
  presetFitsScope,
  presetReason,
  remoteRoles,
  resolvePresetScope,
  unavailableScopeReason,
  upsertPresetSelection,
  type PresetId,
} from './agent-model-presets';
import { applyAgentConfig, TEAM_STOP_PENDING_MESSAGE } from './apply-agent-config';
import {
  readMachineAvailableHarnesses,
  type HarnessAvailability,
} from './assert-agent-harness-available';
import { buildAgentConfigTarget } from './resolve-agent-config-target';
import {
  readHarnessModels,
  resolveSavedWorkspaceAgentConfig,
  validateProposedWorkspaceAgentConfig,
  type AgentConfigReason,
  type ProposedWorkspaceConfig,
} from './resolve-workspace-agent-config';
import { findTeamSwitchStop } from './team-switch-stop';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import {
  resolveActiveTeam,
  toAssignmentToken,
  type AssignmentToken,
} from '../team/active-team-structure';

type ChatroomId = Id<'chatroom_rooms'>;
type WorkspaceId = Id<'chatroom_workspaces'>;

export type AgentModelPresetSlotResult = {
  role: string;
  outcome: 'unchanged' | 'saved' | 'requested' | 'failed';
  reason?: AgentConfigReason | undefined;
};

export type ApplyAgentModelPresetResult =
  | { outcome: 'stale_team'; activeTeam: AssignmentToken | null }
  | { outcome: 'stale_preset' }
  | { outcome: 'unavailable'; reason: AgentConfigReason }
  | {
      outcome: 'complete';
      presetId: PresetId;
      appliedCount: number;
      slots: AgentModelPresetSlotResult[];
    };

interface PlannedWrite {
  role: string;
  machine: Doc<'chatroom_machines'>;
  proposed: Extract<ProposedWorkspaceConfig, { usable: true }>;
  target: Awaited<ReturnType<typeof buildAgentConfigTarget>>;
}

/** One harness-catalogue read per harness in the batch. */
function readHarnessModelsCached(
  ctx: MutationCtx,
  machineId: string,
  harness: string,
  cache: Map<string, Promise<string[] | null>>
): Promise<string[] | null> {
  const existing = cache.get(harness);
  if (existing) return existing;
  const pending = readHarnessModels(ctx, machineId, harness);
  cache.set(harness, pending);
  return pending;
}

/**
 * Preflight order:
 *  1. team token, 2. scope, 3. preset identity and revision, 4. status rows and
 *  the team-switch stop, 5. per-entry classification, 6. writes, 7. selection.
 */
// fallow-ignore-next-line complexity
export async function applyAgentModelPreset(
  ctx: MutationCtx,
  args: {
    chatroomId: ChatroomId;
    workspaceId: WorkspaceId;
    presetId: PresetId;
    expectedTeam: AssignmentToken;
    expectedPresetUpdatedAt: number;
    requestedBy: Id<'users'>;
  }
): Promise<ApplyAgentModelPresetResult> {
  // 1. Team token first, so a switch that landed after the preview writes nothing.
  const resolvedTeam = await resolveActiveTeam(ctx, args.chatroomId);
  const currentToken = toAssignmentToken(resolvedTeam?.active ?? null);
  if (
    !resolvedTeam ||
    !currentToken ||
    currentToken.teamStructureId !== args.expectedTeam.teamStructureId ||
    currentToken.updatedAt !== args.expectedTeam.updatedAt
  ) {
    return { outcome: 'stale_team', activeTeam: currentToken };
  }

  // 2. Scope: the active workspace and its owning machine.
  const resolvedScope = await resolvePresetScope(ctx, args);
  if (!resolvedScope.ok) {
    return { outcome: 'unavailable', reason: unavailableScopeReason(resolvedScope) };
  }
  const { scope } = resolvedScope;

  // 3. The preset identity and revision the user reviewed.
  const preset = await ctx.db.get('chatroom_agentModelPresets', args.presetId);
  if (
    !presetFitsScope(
      preset,
      { teamId: scope.teamId, machineId: scope.machine.machineId },
      args.requestedBy
    )
  ) {
    return { outcome: 'stale_preset' };
  }
  if (preset.updatedAt !== args.expectedPresetUpdatedAt) return { outcome: 'stale_preset' };

  // 4. One team-switch stop read, shared by every entry.
  const stopPending = (await findTeamSwitchStop(ctx, { chatroomId: args.chatroomId })) !== null;
  const availability: HarnessAvailability = {
    harnesses: await readMachineAvailableHarnesses(ctx, scope.machine.machineId),
  };
  const harnessModelCache = new Map<string, Promise<string[] | null>>();

  const roleIndex = new Map(
    remoteRoles(scope).map((member) => [member.role.trim().toLowerCase(), member.role] as const)
  );
  const results: AgentModelPresetSlotResult[] = [];
  const writes: PlannedWrite[] = [];

  for (const entry of preset.entries) {
    const canonicalRole = roleIndex.get(entry.role.trim().toLowerCase());
    if (!canonicalRole) {
      results.push({
        role: entry.role,
        outcome: 'failed',
        reason: presetReason(
          'role_not_in_team',
          `Role "${entry.role}" is not part of the active team`
        ),
      });
      continue;
    }
    const target = await buildAgentConfigTarget(ctx, {
      chatroomId: args.chatroomId,
      teamStructureId: scope.teamStructureId,
      teamId: scope.teamId,
      role: canonicalRole,
      workspace: scope.workspace,
    });

    // A custom-agent snapshot is protected: reject it before the unchanged shortcut.
    if (target.previous && target.previous.agentType !== 'remote') {
      results.push({
        role: canonicalRole,
        outcome: 'failed',
        reason: presetReason(
          'custom_agent',
          'This role runs a custom agent and cannot be reconfigured'
        ),
      });
      continue;
    }

    const harnessModels = await readHarnessModelsCached(
      ctx,
      scope.machine.machineId,
      entry.agentHarness,
      harnessModelCache
    );
    const proposed = await validateProposedWorkspaceAgentConfig(ctx, {
      target,
      proposed: { agentHarness: entry.agentHarness, model: entry.model },
      requestedBy: args.requestedBy,
      machine: scope.machine,
      availability,
      harnessModels,
    });
    if (!proposed.usable) {
      results.push({ role: canonicalRole, outcome: 'failed', reason: proposed.reason });
      continue;
    }

    const saved = await resolveSavedWorkspaceAgentConfig(ctx, {
      target,
      requestedBy: args.requestedBy,
      machine: scope.machine,
      availability,
    });
    if (
      saved.usable &&
      target.previous &&
      target.previous.agentHarness === entry.agentHarness &&
      target.previous.model.trim() === entry.model.trim()
    ) {
      results.push({ role: canonicalRole, outcome: 'unchanged' });
      continue;
    }

    if (target.previous && stopPending) {
      // A changed saved configuration appends a start request, which is a launch
      // and waits for the team-switch stop.
      results.push({
        role: canonicalRole,
        outcome: 'failed',
        reason: { code: 'team_stop_pending', message: TEAM_STOP_PENDING_MESSAGE },
      });
      continue;
    }

    writes.push({ role: canonicalRole, machine: scope.machine, proposed, target });
    results.push({ role: canonicalRole, outcome: 'saved' });
  }

  // 5. Writes happen only after every entry passed the read-only preflight.
  let appliedCount = 0;
  const outcomeByRole = new Map<string, 'unchanged' | 'saved' | 'requested'>();
  for (const write of writes) {
    const applied = await applyAgentConfig(ctx, {
      target: write.target,
      chatroomId: write.target.chatroomId,
      agentHarness: write.proposed.effective.agentHarness,
      model: write.proposed.effective.model,
      requestedBy: args.requestedBy,
      machine: write.machine,
      plan: { machine: write.machine, effective: write.proposed.effective },
    });
    if (applied.outcome !== 'unchanged') appliedCount += 1;
    outcomeByRole.set(write.role.trim().toLowerCase(), applied.outcome);
  }
  for (const result of results) {
    if (result.outcome !== 'saved') continue;
    const outcome = outcomeByRole.get(result.role.trim().toLowerCase());
    if (outcome) result.outcome = outcome;
  }

  // 6. The selection always follows a confirmed (non-stale) apply, even a partial one.
  await upsertPresetSelection(ctx, {
    chatroomId: args.chatroomId,
    userId: args.requestedBy,
    presetId: args.presetId,
    now: Date.now(),
  });

  return { outcome: 'complete', presetId: args.presetId, appliedCount, slots: results };
}
