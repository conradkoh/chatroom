import { AGENT_OPERATION_BUDGET, takeWithinLimit } from './agent-operation-limits';
import { assertMachineBelongsToChatroom } from './assert-machine-belongs-to-chatroom';
import { buildAgentConfigTarget, type AgentConfigTarget } from './resolve-agent-config-target';
import {
  resolveSavedWorkspaceAgentConfig,
  type AgentConfigReasonCode,
  type HarnessAvailability,
} from './resolve-workspace-agent-config';
import { startAgent } from './start-agent';
import type { LiveStartSet } from './workspace-live-start';
import { classifyWorkspaceRoleStatus } from './workspace-role-status';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { AgentStartReasonCode } from '../../entities/agent';
import { getTeamStructure } from '../../entities/team-presets';
import { getActiveTeamStructure } from '../team/active-team-structure';
import { getPrimaryWorkspaceForChatroom } from '../workspace/get-primary-workspace-for-chatroom';

export type StartAgentFromCurrentConfigResult =
  | {
      status: 'started';
      role: string;
      machineId: string;
      commandId: Id<'chatroom_machineCommandInbox'>;
      /** True when an equivalent pending/processing command already covered the slot. */
      deduplicated: boolean;
    }
  | { status: 'already_online'; role: string; machineId?: string | undefined }
  | {
      status: 'skipped';
      role: string;
      reason: string;
      code?: AgentConfigReasonCode | undefined;
    };

export interface StartAgentFromCurrentConfigInput {
  chatroomId: Id<'chatroom_rooms'>;
  workspaceId?: Id<'chatroom_workspaces'> | undefined;
  role: string;
  requestedBy: Id<'users'>;
  /** Pre-resolved workspace-exact target for the bulk start path. */
  target?: AgentConfigTarget | undefined;
  /** Preloaded machine for the target's machine (memoized across a bulk start). */
  machine?: Doc<'chatroom_machines'> | null | undefined;
  /** Preloaded harness availability for the target's machine. */
  availability?: HarnessAvailability | undefined;
  /** Preloaded room status rows (bulk start reads the table once). */
  statusRows?: readonly Doc<'chatroom_agentRoleStatusReadModel'>[] | undefined;
  /**
   * Bounded live start/restart set for the target machines. Bulk start uses the
   * same workspace-exact liveness as preview/confirm, so a pending restart is
   * already starting and never enqueues a second launch.
   */
  liveStarts?: LiveStartSet | undefined;
  /** Bounded live rows carried into command dedup (no second unbounded read). */
  dedupCandidates?: readonly Doc<'chatroom_machineCommandInbox'>[] | undefined;
}

/**
 * Start a configured role from its workspace-exact saved snapshot.
 *
 * The saved snapshot is authoritative and is never rewritten: this uses the
 * snapshot-preserving `startAgent` mode and only refreshes the daemon's config
 * cache when its last published configuration differs. A role already online
 * (or stopping) is classified without enqueueing anything.
 */
// fallow-ignore-next-line complexity
export async function startAgentFromCurrentWorkspaceConfig(
  ctx: MutationCtx,
  input: StartAgentFromCurrentConfigInput
): Promise<StartAgentFromCurrentConfigResult> {
  const role = input.role.trim();
  if (!role) return { status: 'skipped', role, reason: 'Role is required' };

  const target = input.target ?? (await resolveTarget(ctx, input));
  if ('status' in target) return target;
  const { role: targetRole } = target;

  const online = await findOnlineStatus(ctx, input.chatroomId, target, input.statusRows);
  if (online === 'stopping') {
    return {
      status: 'skipped',
      role: targetRole,
      reason: 'Agent is stopping',
      code: 'stopping',
    };
  }
  if (online === 'online') {
    return { status: 'already_online', role: targetRole, machineId: target.machineId };
  }

  const saved = await resolveSavedWorkspaceAgentConfig(ctx, {
    target,
    requestedBy: input.requestedBy,
    machine: input.machine,
    availability: input.availability,
  });
  if (!saved.usable) {
    return {
      status: 'skipped',
      role: targetRole,
      reason: saved.reason.message,
      code: saved.reason.code,
    };
  }
  const previous = saved.target.previous;
  if (!previous?.agentHarness) {
    // Narrowing guard only: a usable snapshot always carries a harness.
    return {
      status: 'skipped',
      role: targetRole,
      reason: 'Saved launch configuration is incomplete',
    };
  }

  // A queued start or restart already covers this exact slot: report its
  // command instead of enqueueing a competing launch.
  const live = input.liveStarts?.find({
    role: targetRole,
    machineId: target.machineId,
    workingDir: previous.workingDir,
  });
  if (live) {
    return {
      status: 'started',
      role: targetRole,
      machineId: target.machineId,
      commandId: live.commandId,
      deduplicated: true,
    };
  }

  const started = await startAgent(
    ctx,
    {
      machineId: target.machineId,
      chatroomId: input.chatroomId,
      workspaceId: target.workspace._id,
      role: targetRole,
      userId: input.requestedBy,
      model: previous.model,
      agentHarness: previous.agentHarness,
      workingDir: previous.workingDir,
      reason: AgentStartReasonCode.USER_START,
      wantResume: previous.wantResume,
      configurationSource: 'saved',
      ...(input.dedupCandidates === undefined ? {} : { dedupCandidates: input.dedupCandidates }),
    },
    saved.machine
  );

  return {
    status: 'started',
    role: targetRole,
    machineId: target.machineId,
    commandId: started.commandId,
    deduplicated: started.deduplicated,
  };
}

/**
 * Direct/scheduled-wake fallback: explicit workspace → primary workspace, with
 * the existing team-role and machine-binding rules preserved.
 */
// fallow-ignore-next-line complexity
async function resolveTarget(
  ctx: MutationCtx,
  input: StartAgentFromCurrentConfigInput
): Promise<AgentConfigTarget | StartAgentFromCurrentConfigResult> {
  const activeTeam = await getActiveTeamStructure(ctx, input.chatroomId);
  if (!activeTeam)
    return { status: 'skipped', role: input.role, reason: 'No active team structure' };
  const chatroom = await ctx.db.get('chatroom_rooms', input.chatroomId);
  const team = getTeamStructure({
    teamId: activeTeam.teamStructureId,
    persistedRoles: chatroom?.teamRoles ?? null,
    persistedEntryPoint: chatroom?.teamEntryPoint ?? null,
  });
  const role = input.role.trim();
  if (!team.roles.some((candidate) => candidate.role.toLowerCase() === role.toLowerCase())) {
    return {
      status: 'skipped',
      role,
      reason: 'Role is not part of the active team',
      code: 'role_not_in_team',
    };
  }

  const workspace = input.workspaceId
    ? await ctx.db.get('chatroom_workspaces', input.workspaceId)
    : await getPrimaryWorkspaceForChatroom(ctx, input.chatroomId, { fallbackToNewest: false });
  if (
    workspace &&
    (workspace.chatroomId !== input.chatroomId || workspace.removedAt !== undefined)
  ) {
    return {
      status: 'skipped',
      role,
      reason: 'Workspace is not active in this chatroom',
      code: 'inactive_workspace',
    };
  }
  if (!workspace)
    return {
      status: 'skipped',
      role,
      reason: 'No active primary workspace',
      code: 'inactive_workspace',
    };

  const target = await buildAgentConfigTarget(ctx, {
    chatroomId: input.chatroomId,
    teamStructureId: activeTeam.teamStructureId,
    teamId: team.teamId,
    role,
    workspace,
  });

  if (target.previous?.machineId) {
    await assertMachineBelongsToChatroom(ctx, {
      chatroomId: input.chatroomId,
      machineId: target.previous.machineId,
      role,
      allowNewMachine: false,
    });
  }
  return target;
}

/**
 * Exact workspace row wins; a legacy row (no workspace id) qualifies only on the
 * same machine + normalized directory, matching the strict snapshot lookup.
 */
async function findOnlineStatus(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  target: AgentConfigTarget,
  preloaded?: readonly Doc<'chatroom_agentRoleStatusReadModel'>[] | undefined
): Promise<'online' | 'stopping' | null> {
  const statusRows =
    preloaded ??
    (await takeWithinLimit(
      ctx.db
        .query('chatroom_agentRoleStatusReadModel')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId)),
      AGENT_OPERATION_BUDGET.statusRows,
      'status row'
    ));
  return classifyWorkspaceRoleStatus({
    statusRows,
    role: target.role,
    workspaceId: target.workspace._id,
    machineId: target.machineId,
    workingDir: target.workingDir,
  });
}

export type StartAgentsResult = {
  started: string[];
  skipped: { role: string; reason: string }[];
  failed: { role: string; error: string }[];
};

// fallow-ignore-next-line complexity
export async function startAgentsFromCurrentConfig(
  ctx: MutationCtx,
  input: {
    chatroomId: Id<'chatroom_rooms'>;
    workspaceId?: Id<'chatroom_workspaces'> | undefined;
    roles: readonly string[];
    requestedBy: Id<'users'>;
  }
): Promise<StartAgentsResult> {
  const result: StartAgentsResult = { started: [], skipped: [], failed: [] };
  for (const role of input.roles) {
    try {
      const started = await startAgentFromCurrentWorkspaceConfig(ctx, {
        chatroomId: input.chatroomId,
        workspaceId: input.workspaceId,
        role,
        requestedBy: input.requestedBy,
      });
      if (started.status === 'started') result.started.push(started.role);
      else if (started.status === 'already_online') {
        result.skipped.push({ role: started.role, reason: 'Agent is already online' });
      } else {
        result.skipped.push({ role: started.role, reason: started.reason });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[agents] failed to start ${role}@${input.chatroomId}: ${message}`);
      result.failed.push({ role, error: message });
    }
  }
  return result;
}
