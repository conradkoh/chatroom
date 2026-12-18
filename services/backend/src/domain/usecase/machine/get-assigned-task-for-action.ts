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
import { getRolePlacementOrLegacy, type RolePlacementView } from '../agent/get-role-placement';

/**
 * Projects one task row and its role's placement view into the exact action view
 * returned by `getAssignedTaskForAction`. Returns null for an inactive task or a
 * malformed ephemeral placement so callers fall back to the existing path.
 *
 * Callers own the machine, role and remote-routing checks; this function
 * assumes the placement already belongs to the role being delivered to.
 */
export function buildAssignedTaskViewForAction(input: {
  task: Doc<'chatroom_tasks'>;
  placement: RolePlacementView;
}): AssignedTaskView | null {
  const { task, placement } = input;
  if (
    task.status !== 'pending' &&
    task.status !== 'acknowledged' &&
    task.status !== 'in_progress'
  ) {
    return null;
  }

  const ephemeral = isEphemeralAgentRole(placement.role)
    ? placement.agentHarness && placement.model && placement.workingDir
      ? {
          agentHarness: placement.agentHarness,
          model: placement.model,
          workingDir: placement.workingDir,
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
      role: placement.role,
      machineId: placement.machineId,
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

  const placement = await getRolePlacementOrLegacy(ctx, {
    chatroomId: task.chatroomId,
    role: input.role,
  });
  if (!placement || placement.machineId !== input.machineId) return null;

  return buildAssignedTaskViewForAction({ task, placement });
}
