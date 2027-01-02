/**
 * Start the child's agents from the child's effective launch configuration.
 *
 * For each role in the child's active team, the harness and model come from the
 * first source that has an entry for the role:
 *   1. the child's saved launch row for the role in the child workspace;
 *   2. when the setup row's `agentModelPresetChoice` is `'chosen'`, the entry
 *      for the role in the preset named by the child's selection row;
 *   3. otherwise, the parent's newest saved launch row for the role.
 *
 * The child supplies the machine, workspace and working directory. A fresh
 * copy never resumes a parent session. A role whose source is unusable is
 * reported and never blocks the run's message.
 */

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { AgentStartReasonCode, type AgentHarness } from '../../entities/agent';
import { presetFitsScope, readSelection } from '../agent/agent-model-presets';
import { listLastSentLaunchRequestsForChatroom } from '../agent/get-last-sent-launch-request';
import { buildAgentConfigTarget } from '../agent/resolve-agent-config-target';
import {
  resolveSavedWorkspaceAgentConfig,
  validateProposedWorkspaceAgentConfig,
} from '../agent/resolve-workspace-agent-config';
import { startAgent } from '../agent/start-agent';
import { getEphemeralSetup } from '../chatroom/ephemeral-eligibility';
import { resolveActiveTeam } from '../team/active-team-structure';
import { getPrimaryWorkspaceForChatroom } from '../workspace/get-primary-workspace-for-chatroom';

export interface SkippedInheritedRole {
  role: string;
  reason: string;
}

export interface StartInheritedAgentsResult {
  started: string[];
  skipped: SkippedInheritedRole[];
}

type RoleStartSource =
  { ok: true; agentHarness: AgentHarness; model: string } | { ok: false; reason: string };

/**
 * Where a role takes its harness and model when the child has no saved launch
 * row: the chosen child preset, or the inherited parent launch rows.
 */
type RoleFallback =
  | { kind: 'chosen'; preset: Doc<'chatroom_agentModelPresets'> | null }
  | { kind: 'inherit'; parentRows: Map<string, Doc<'chatroom_agentLastSentLaunchRequests'>> };

interface ChildStartContext {
  childChatroomId: Id<'chatroom_rooms'>;
  parentChatroomId: Id<'chatroom_rooms'>;
  teamStructureId: string;
  teamId: string;
  workspace: Doc<'chatroom_workspaces'>;
  ownerId: Id<'users'>;
  machine: Doc<'chatroom_machines'>;
  fallback: RoleFallback;
}

/** The newest snapshot per normalized role. */
function newestByRole(
  rows: Doc<'chatroom_agentLastSentLaunchRequests'>[]
): Map<string, Doc<'chatroom_agentLastSentLaunchRequests'>> {
  const newest = new Map<string, Doc<'chatroom_agentLastSentLaunchRequests'>>();
  for (const row of rows) {
    const key = row.role.trim().toLowerCase();
    const current = newest.get(key);
    if (current === undefined || row.requestedAt > current.requestedAt) newest.set(key, row);
  }
  return newest;
}

/** The child's selection preset when it fits the child team and machine scope. */
async function readChildPreset(
  ctx: MutationCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    teamId: string;
    machineId: string;
    ownerId: Id<'users'>;
  }
): Promise<Doc<'chatroom_agentModelPresets'> | null> {
  const selection = await readSelection(ctx, args.chatroomId);
  if (selection === null) return null;
  const preset = await ctx.db.get('chatroom_agentModelPresets', selection.presetId);
  return presetFitsScope(preset, { teamId: args.teamId, machineId: args.machineId }, args.ownerId)
    ? preset
    : null;
}

/** Resolve one role's harness and model from the first source with an entry. */
// fallow-ignore-next-line complexity
async function resolveRoleStart(
  ctx: MutationCtx,
  input: ChildStartContext & { role: string }
): Promise<RoleStartSource> {
  const childTarget = await buildAgentConfigTarget(ctx, {
    chatroomId: input.childChatroomId,
    teamStructureId: input.teamStructureId,
    teamId: input.teamId,
    role: input.role,
    workspace: input.workspace,
  });

  // 1. The child's saved launch row for this workspace.
  const childRow = childTarget.previous;
  if (childRow !== null) {
    const saved = await resolveSavedWorkspaceAgentConfig(ctx, {
      target: childTarget,
      requestedBy: input.ownerId,
      machine: input.machine,
    });
    if (!saved.usable) return { ok: false, reason: saved.reason.code };
    return { ok: true, agentHarness: childRow.agentHarness, model: childRow.model };
  }

  // 2. The chosen child preset entry for this role.
  if (input.fallback.kind === 'chosen') {
    const preset = input.fallback.preset;
    const entry = preset?.entries.find(
      (candidate) => candidate.role.trim().toLowerCase() === input.role.trim().toLowerCase()
    );
    if (entry === undefined) {
      return {
        ok: false,
        reason: preset === null ? 'No child preset selected' : 'No preset entry for role',
      };
    }
    const proposed = await validateProposedWorkspaceAgentConfig(ctx, {
      target: childTarget,
      proposed: { agentHarness: entry.agentHarness, model: entry.model },
      requestedBy: input.ownerId,
      machine: input.machine,
    });
    if (!proposed.usable) return { ok: false, reason: proposed.reason.code };
    return {
      ok: true,
      agentHarness: proposed.effective.agentHarness,
      model: proposed.effective.model,
    };
  }

  // 3. The inherited parent launch row.
  const parentRow = input.fallback.parentRows.get(input.role.trim().toLowerCase());
  if (parentRow === undefined) return { ok: false, reason: 'No saved parent configuration' };
  if (parentRow.workspaceId === undefined) return { ok: false, reason: 'Parent workspace is gone' };
  const parentWorkspace = await ctx.db.get('chatroom_workspaces', parentRow.workspaceId);
  if (parentWorkspace === null || parentWorkspace.removedAt !== undefined) {
    return { ok: false, reason: 'Parent workspace is gone' };
  }
  const parentTarget = await buildAgentConfigTarget(ctx, {
    chatroomId: input.parentChatroomId,
    teamStructureId: input.teamStructureId,
    teamId: input.teamId,
    role: input.role,
    workspace: parentWorkspace,
  });
  const saved = await resolveSavedWorkspaceAgentConfig(ctx, {
    target: parentTarget,
    requestedBy: input.ownerId,
  });
  if (!saved.usable) return { ok: false, reason: saved.reason.code };
  return { ok: true, agentHarness: parentRow.agentHarness, model: parentRow.model };
}

/**
 * Start every team role from the child's effective launch configuration.
 * `wantResume` is false because the child workspace is a fresh copy.
 */
// fallow-ignore-next-line complexity
export async function startInheritedAgents(
  ctx: MutationCtx,
  input: {
    childChatroomId: Id<'chatroom_rooms'>;
    parentChatroomId: Id<'chatroom_rooms'>;
    ownerId: Id<'users'>;
  }
): Promise<StartInheritedAgentsResult> {
  const resolved = await resolveActiveTeam(ctx, input.childChatroomId);
  if (resolved === null) return { started: [], skipped: [] };

  const roles = resolved.structure.roles
    .map(({ role }) => role)
    .filter((role) => role.trim().toLowerCase() !== 'user');
  const skipAll = (reason: string): StartInheritedAgentsResult => ({
    started: [],
    skipped: roles.map((role) => ({ role, reason })),
  });

  const childWorkspace = await getPrimaryWorkspaceForChatroom(ctx, input.childChatroomId, {
    fallbackToNewest: false,
  });
  if (childWorkspace === null) return skipAll('No child workspace');

  const machine = await ctx.db
    .query('chatroom_machines')
    .withIndex('by_machineId', (q) => q.eq('machineId', childWorkspace.machineId))
    .first();
  if (machine === null) return skipAll('The child machine is not registered');

  const setup = await getEphemeralSetup(ctx, input.childChatroomId);
  const fallback: RoleFallback =
    setup?.agentModelPresetChoice === 'chosen'
      ? {
          kind: 'chosen',
          preset: await readChildPreset(ctx, {
            chatroomId: input.childChatroomId,
            teamId: resolved.structure.teamId,
            machineId: childWorkspace.machineId,
            ownerId: input.ownerId,
          }),
        }
      : {
          kind: 'inherit',
          parentRows: newestByRole(
            await listLastSentLaunchRequestsForChatroom(ctx, {
              chatroomId: input.parentChatroomId,
              teamStructureId: resolved.active.teamStructureId,
            })
          ),
        };

  const source: ChildStartContext = {
    childChatroomId: input.childChatroomId,
    parentChatroomId: input.parentChatroomId,
    teamStructureId: resolved.active.teamStructureId,
    teamId: resolved.structure.teamId,
    workspace: childWorkspace,
    ownerId: input.ownerId,
    machine,
    fallback,
  };
  const started: string[] = [];
  const skipped: SkippedInheritedRole[] = [];

  for (const role of roles) {
    const start = await resolveRoleStart(ctx, { ...source, role });
    if (!start.ok) {
      skipped.push({ role, reason: start.reason });
      continue;
    }
    try {
      await startAgent(
        ctx,
        {
          machineId: childWorkspace.machineId,
          chatroomId: input.childChatroomId,
          workspaceId: childWorkspace._id,
          role,
          userId: input.ownerId,
          model: start.model,
          agentHarness: start.agentHarness,
          workingDir: childWorkspace.workingDir,
          reason: AgentStartReasonCode.USER_START,
          wantResume: false,
        },
        machine
      );
      started.push(role);
    } catch (error) {
      skipped.push({
        role,
        reason: error instanceof Error ? error.message : 'Could not start the role',
      });
    }
  }

  return { started, skipped };
}
