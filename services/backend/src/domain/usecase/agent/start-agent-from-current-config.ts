import type { HarnessAvailability } from './assert-agent-harness-available';
import { assertMachineBelongsToChatroom } from './assert-machine-belongs-to-chatroom';
import { buildAgentConfigTarget, type AgentConfigTarget } from './resolve-agent-config-target';
import {
  resolveSavedWorkspaceAgentConfig,
  type AgentConfigReasonCode,
} from './resolve-workspace-agent-config';
import { startAgent } from './start-agent';
import type { LiveStartSet } from './workspace-live-start';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { AgentStartReasonCode } from '../../entities/agent';
import { resolveActiveTeam } from '../team/active-team-structure';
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
  /**
   * Bounded live start/restart set for the target machines. Bulk start uses the
   * same workspace-exact command dedup as preview/confirm, so a pending command
   * is reported instead of enqueueing a second launch.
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
 * cache when its last published configuration differs. Convex validates
 * authority only and appends one start action; the daemon decides whether the
 * slot starts or no-ops because it is already running.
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
  const resolvedTeam = await resolveActiveTeam(ctx, input.chatroomId);
  if (!resolvedTeam)
    return { status: 'skipped', role: input.role, reason: 'No active team structure' };
  const { active: activeTeam, structure: team } = resolvedTeam;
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
