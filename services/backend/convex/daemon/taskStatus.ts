import { v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { WorkspaceTaskInboxEventStatus } from '../../src/domain/entities/chatroom-workspace-task-inbox';
import { normalizePlacementRole } from '../../src/domain/usecase/agent/get-role-placement';
import { clearTaskDeliveryFailure } from '../../src/domain/usecase/machine/clear-task-delivery-failure';
import { listAssignedTaskStatusForMachine } from '../../src/domain/usecase/machine/list-assigned-task-status-for-machine';
import { recordTaskDeliveryFailure } from '../../src/domain/usecase/machine/record-task-delivery-failure';
import { releaseTasksOnDaemonShutdown } from '../../src/domain/usecase/task/release-tasks-on-daemon-shutdown';
import { internalQuery, mutation, query } from '../_generated/server';
import { requireMachineOwner } from '../auth/cli/machineAccess';

/** Authoritative deliverable task statuses for daemon boot recovery/watchers. */
export const listActive = query({
  args: {
    ...SessionIdArg,
    machineId: v.string(),
    chatroomId: v.optional(v.id('chatroom_rooms')),
    role: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireMachineOwner(ctx, args.sessionId, args.machineId);
    return listAssignedTaskStatusForMachine(ctx, {
      machineId: args.machineId,
      ...(args.chatroomId === undefined ? {} : { chatroomId: args.chatroomId }),
      ...(args.role === undefined ? {} : { role: args.role }),
    });
  },
});

/**
 * Zero-legacy-rows check for the P7 contract. Counts routable launch requests
 * for active team structures whose (chatroomId, role) has no placement, and
 * pending task-inbox rows. Both must be zero before the legacy path is removed.
 * Internal: run `npx convex run daemon/taskStatus:getLegacyRoutingCounts`.
 */
export const getLegacyRoutingCounts = internalQuery({
  args: {},
  handler: async (ctx) => {
    const [activeStructures, launchRequests, placements, inboxRows] = await Promise.all([
      ctx.db.query('chatroom_activeTeamStructures').collect(),
      ctx.db.query('chatroom_agentLastSentLaunchRequests').collect(),
      ctx.db.query('chatroom_agentRolePlacements').collect(),
      ctx.db.query('chatroomWorkspaceTaskInbox').collect(),
    ]);

    const activeStructureByChatroom = new Map(
      activeStructures.map((row) => [row.chatroomId, row.teamStructureId])
    );
    const placementKey = (chatroomId: string, role: string) =>
      `${chatroomId}:${normalizePlacementRole(role)}`;
    const placedKeys = new Set(placements.map((row) => placementKey(row.chatroomId, row.role)));
    const legacyOnlyLaunchRequests = launchRequests.filter(
      (row) =>
        row.agentType === 'remote' &&
        activeStructureByChatroom.get(row.chatroomId) === row.teamStructureId &&
        !placedKeys.has(placementKey(row.chatroomId, row.role))
    ).length;
    const pendingTaskInboxRows = inboxRows.filter(
      (row) => row.status === WorkspaceTaskInboxEventStatus.Pending
    ).length;

    return { legacyOnlyLaunchRequests, pendingTaskInboxRows };
  },
});

/**
 * Reports whether the task row still exists. The daemon checks a departed feed
 * task: a missing row means the task was deleted; an existing row means the
 * task completed or moved.
 */
export const getTaskPresence = query({
  args: {
    ...SessionIdArg,
    machineId: v.string(),
    taskId: v.id('chatroom_tasks'),
  },
  handler: async (ctx, args) => {
    await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const task = await ctx.db.get('chatroom_tasks', args.taskId);
    return { exists: task !== null };
  },
});

export const clearDeliveryFailure = mutation({
  args: {
    ...SessionIdArg,
    machineId: v.string(),
    taskId: v.id('chatroom_tasks'),
    expectedReason: v.optional(
      v.union(v.literal('task_not_deliverable'), v.literal('delivery_retrying'))
    ),
  },
  handler: async (ctx, args) => {
    const auth = await requireMachineOwner(ctx, args.sessionId, args.machineId);
    return clearTaskDeliveryFailure(ctx, {
      taskId: args.taskId,
      machineId: args.machineId,
      expectedReason: args.expectedReason,
      actorUserId: auth.userId,
    });
  },
});

export const recordDeliveryFailure = mutation({
  args: {
    ...SessionIdArg,
    machineId: v.string(),
    taskId: v.id('chatroom_tasks'),
    reason: v.union(
      v.literal('no_agent_config'),
      v.literal('unsupported_harness'),
      v.literal('injection_not_confirmed'),
      v.literal('task_not_deliverable'),
      v.literal('assigned_elsewhere'),
      v.literal('redelivery_exhausted'),
      v.literal('delivery_retrying')
    ),
  },
  handler: async (ctx, args) => {
    const auth = await requireMachineOwner(ctx, args.sessionId, args.machineId);
    return recordTaskDeliveryFailure(ctx, {
      taskId: args.taskId,
      reason: args.reason,
      occurredAt: Date.now(),
      machineId: args.machineId,
      actorUserId: auth.userId,
    });
  },
});

/**
 * Daemon shutdown: move every non-pending task the machine's roles hold back
 * to `pending`. A later explicit agent start can deliver the task; boot alone
 * does not start an agent from a recovered task. No agent on the machine can
 * be processing tasks once the daemon has exited.
 */
export const releaseMachineTasks = mutation({
  args: { ...SessionIdArg, machineId: v.string() },
  handler: async (ctx, args) => {
    const auth = await requireMachineOwner(ctx, args.sessionId, args.machineId);
    return releaseTasksOnDaemonShutdown(ctx, {
      machineId: args.machineId,
      actorUserId: auth.userId,
    });
  },
});
