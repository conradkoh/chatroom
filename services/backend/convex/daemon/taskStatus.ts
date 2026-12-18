import { v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { clearTaskDeliveryFailure } from '../../src/domain/usecase/machine/clear-task-delivery-failure';
import { listAssignedTaskStatusForMachine } from '../../src/domain/usecase/machine/list-assigned-task-status-for-machine';
import { recordTaskDeliveryFailure } from '../../src/domain/usecase/machine/record-task-delivery-failure';
import { releaseTasksOnDaemonShutdown } from '../../src/domain/usecase/task/release-tasks-on-daemon-shutdown';
import { mutation, query } from '../_generated/server';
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
