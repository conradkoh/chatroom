// fallow-ignore-file complexity

/**
 * Use Case: Fetch one assigned task with full content for daemon action (nudge/inject).
 */

import { isEphemeralAgentRole } from '@workspace/shared/domain/agent-role';
import { normalizeTaskEnvelope } from '@workspace/shared/domain/task-envelope';

import type { AssignedTaskView, GetAssignedTaskForActionInput } from './assigned-tasks-types';
import type { Doc } from '../../../../convex/_generated/dataModel';
import type { QueryCtx } from '../../../../convex/_generated/server';
import { retireEnhancedTaskEnvelope } from '../../../../convex/lib/enhancedModeRetirement';
import { WorkspaceTaskAssigneeType } from '../../entities/chatroom-workspace-task-inbox';
import { getLastSentLaunchRequestForRole } from '../agent/get-last-sent-launch-request';

/**
 * Projects one task row and its role's launch request into the exact action view
 * returned by `getAssignedTaskForAction`. Returns null for an inactive task or a
 * malformed ephemeral launch request so callers fall back to the existing path.
 *
 * Callers own the machine, role and remote-launch checks; this function assumes
 * the launch request already belongs to the role being delivered to.
 */
export function buildAssignedTaskViewForAction(input: {
  task: Doc<'chatroom_tasks'>;
  launchRequest: Doc<'chatroom_agentLastSentLaunchRequests'>;
}): AssignedTaskView | null {
  const { task, launchRequest } = input;
  if (
    task.status !== 'pending' &&
    task.status !== 'acknowledged' &&
    task.status !== 'in_progress'
  ) {
    return null;
  }

  const ephemeral = isEphemeralAgentRole(launchRequest.role)
    ? launchRequest.agentHarness && launchRequest.model && launchRequest.workingDir
      ? {
          agentHarness: launchRequest.agentHarness,
          model: launchRequest.model,
          workingDir: launchRequest.workingDir,
        }
      : null
    : undefined;
  if (ephemeral === null) return null;

  // Persisted envelopes may still hold the retired `code:enhanced` mode. Remap
  // through the shared retirement helper before exposing the typed envelope.
  const taskEnvelope =
    task.taskEnvelope === undefined
      ? undefined
      : normalizeTaskEnvelope({
          taskEnvelope: retireEnhancedTaskEnvelope(task.taskEnvelope) ?? task.taskEnvelope,
        });

  return {
    taskId: task._id,
    chatroomId: task.chatroomId,
    status: task.status,
    assignedTo: task.assignedTo,
    updatedAt: task.updatedAt,
    createdAt: task.createdAt,
    agentConfig: {
      role: launchRequest.role,
      machineId: launchRequest.machineId,
    },
    assignee: ephemeral
      ? { type: WorkspaceTaskAssigneeType.Ephemeral, ephemeral }
      : { type: WorkspaceTaskAssigneeType.Permanent },
    taskContent: task.content,
    taskEnvelope,
    startInNewSession: task.startInNewSession,
  };
}

export async function getAssignedTaskForAction(
  ctx: QueryCtx,
  input: GetAssignedTaskForActionInput
): Promise<AssignedTaskView | null> {
  const machine = await ctx.db
    .query('chatroom_machines')
    .withIndex('by_machineId', (q) => q.eq('machineId', input.machineId))
    .first();
  if (!machine || machine.userId !== input.userId) return null;

  const task = await ctx.db.get('chatroom_tasks', input.taskId);
  if (!task) return null;
  if (task.assignedTo?.toLowerCase() !== input.role.toLowerCase()) return null;

  const launchRequest = await getLastSentLaunchRequestForRole(ctx, {
    chatroomId: task.chatroomId,
    role: input.role,
  });
  if (!launchRequest || launchRequest.agentType !== 'remote') return null;
  if (launchRequest.machineId !== input.machineId) return null;

  return buildAssignedTaskViewForAction({ task, launchRequest });
}
