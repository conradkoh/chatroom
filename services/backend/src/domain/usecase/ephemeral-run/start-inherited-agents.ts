/**
 * Start a child's agents from the parent's saved launch configuration.
 *
 * The configuration is remapped onto the child's copied workspace: the parent
 * supplies the model and harness, and the child supplies the machine, workspace
 * and working directory. A fresh copy never resumes a parent session. A role
 * that cannot start is reported and never blocks the run's message.
 */

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { AgentStartReasonCode } from '../../entities/agent';
import { listLastSentLaunchRequestsForChatroom } from '../agent/get-last-sent-launch-request';
import { buildAgentConfigTarget } from '../agent/resolve-agent-config-target';
import { resolveSavedWorkspaceAgentConfig } from '../agent/resolve-workspace-agent-config';
import { startAgent } from '../agent/start-agent';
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

/** The newest parent snapshot per normalized role. */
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

/**
 * Start every team role that has a usable parent configuration.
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

  const parentRows = newestByRole(
    await listLastSentLaunchRequestsForChatroom(ctx, {
      chatroomId: input.parentChatroomId,
      teamStructureId: resolved.active.teamStructureId,
    })
  );

  const started: string[] = [];
  const skipped: SkippedInheritedRole[] = [];

  for (const role of roles) {
    const parentRow = parentRows.get(role.trim().toLowerCase());
    if (parentRow === undefined) {
      skipped.push({ role, reason: 'No saved parent configuration' });
      continue;
    }
    if (parentRow.workspaceId === undefined) {
      skipped.push({ role, reason: 'Parent workspace is gone' });
      continue;
    }
    const parentWorkspace = await ctx.db.get('chatroom_workspaces', parentRow.workspaceId);
    if (parentWorkspace === null || parentWorkspace.removedAt !== undefined) {
      skipped.push({ role, reason: 'Parent workspace is gone' });
      continue;
    }

    const target = await buildAgentConfigTarget(ctx, {
      chatroomId: input.parentChatroomId,
      teamStructureId: resolved.active.teamStructureId,
      teamId: resolved.structure.teamId,
      role,
      workspace: parentWorkspace,
    });
    const saved = await resolveSavedWorkspaceAgentConfig(ctx, {
      target,
      requestedBy: input.ownerId,
    });
    if (!saved.usable) {
      skipped.push({ role, reason: saved.reason.code });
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
          model: parentRow.model,
          agentHarness: parentRow.agentHarness,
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
