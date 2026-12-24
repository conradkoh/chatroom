import { needsManualQueuePromotion } from '@workspace/shared/domain/entities/work-queue';
import { withTaskEnvelopeSessionPolicy } from '@workspace/shared/domain/task-envelope';
import { ConvexError, v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import {
  NON_FATAL_ERROR_CODES,
  type BackendError,
  type BackendErrorCode,
} from '../config/errorCodes';
import { RECOVERY_GRACE_PERIOD_MS } from '../config/reliability';
import type { Id } from './_generated/dataModel';
import { mutation, query } from './_generated/server';
import { requireChatroomAccess } from './auth/chatroomAccess';
import { requireMachineOwner } from './auth/cli/machineAccess';
import { getSession } from './auth/session';
import { withActiveTeamStructure } from './lib/chatroomTeam';
import { areAllAgentsWaiting, getAndIncrementQueuePosition } from './lib/chatroomUtils';
import { makePromoteNextTaskDeps } from './lib/promoteNextTaskDeps';
import { normalizePersistedTaskEnvelope } from './lib/taskEnvelope';
import { WorkspaceTaskInboxEventType } from '../src/domain/entities/chatroom-workspace-task-inbox';
import { startsPage } from '../src/domain/entities/conversation-page';
import {
  normalizeMarkdownContent,
  withMarkdownContent,
} from '../src/domain/entities/markdown-content';
import { getTeamEntryPoint } from '../src/domain/entities/team';
import { resolveRolePlacement } from '../src/domain/usecase/agent/get-role-placement';
import { authorizeRoomOwnerMachine } from '../src/domain/usecase/agent/room-owner-machine';
import { assertTeamSwitchStopComplete } from '../src/domain/usecase/agent/team-switch-stop';
import { enqueueMachineCommand } from '../src/domain/usecase/machine/enqueue-machine-command';
import { writeWorkspaceTaskInboxEvent } from '../src/domain/usecase/machine/write-workspace-task-inbox-event';
import { acknowledgePendingTask } from '../src/domain/usecase/task/acknowledge-pending-task';
import { syncActiveTaskHeader } from '../src/domain/usecase/task/active-task-header';
import {
  createTask as createTaskUsecase,
  deriveTaskPolicyProjection,
  hasActiveTaskFromMaterializedCounts,
} from '../src/domain/usecase/task/create-task';
import { fetchTaskSourceAttachments } from '../src/domain/usecase/task/fetch-task-source-attachments';
import { promoteNextTask as promoteNextTaskUsecase } from '../src/domain/usecase/task/promote-next-task';
import {
  getTaskReadView as getTaskReadViewUsecase,
  readTask as readTaskUsecase,
} from '../src/domain/usecase/task/read-task';
import { requireTaskBacklogChatroom } from '../src/domain/usecase/task/require-task-backlog-chatroom';
import {
  countActiveTasksFromSource,
  hasActiveTaskFromSource,
  resolveActiveCountsForRead,
} from '../src/domain/usecase/task/task-counts';
import {
  transitionTask,
  type TransitionTaskOptions,
} from '../src/domain/usecase/task/transition-task';
import { writeMachineTaskChange } from '../src/domain/usecase/task/write-machine-task-change';

/** Maximum number of active tasks per chatroom. */
const MAX_ACTIVE_TASKS = 100;

/** Maximum number of tasks to return in list queries. */
const MAX_TASK_LIST_LIMIT = 100;

/**
 * Shared args for single-task mutations scoped to (chatroomId, role, taskId).
 * Extracted so scoped task mutations (read, turn-failure release) share one
 * definition instead of cloning the same args/handler shape.
 */
const singleTaskMutationArgs = {
  ...SessionIdArg,
  chatroomId: v.id('chatroom_rooms'),
  role: v.string(),
  taskId: v.id('chatroom_tasks'),
};

/** Creates a new task in a chatroom (pending status). */
export const createTask = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    content: v.string(),
    createdBy: v.string(),
    sourceMessageId: v.optional(v.id('chatroom_messages')),
    startInNewSession: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    // Validate session and check chatroom access - need chatroom for queue position
    const { chatroom: authorizedChatroom } = await requireChatroomAccess(
      ctx,
      args.sessionId,
      args.chatroomId
    );
    const chatroom = await withActiveTeamStructure(ctx, authorizedChatroom);

    // Check active task limit
    const [pendingTasks, acknowledgedTasks, inProgressTasks] = await Promise.all([
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', args.chatroomId).eq('status', 'pending')
        )
        .collect(),
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', args.chatroomId).eq('status', 'acknowledged')
        )
        .collect(),
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', args.chatroomId).eq('status', 'in_progress')
        )
        .collect(),
    ]);
    const activeTasks = [...pendingTasks, ...acknowledgedTasks, ...inProgressTasks];

    if (activeTasks.length >= MAX_ACTIVE_TASKS) {
      throw new Error(
        `Task limit reached (${MAX_ACTIVE_TASKS}). Complete or cancel existing tasks before adding more.`
      );
    }

    // Get next queue position atomically (prevents race conditions)
    const queuePosition = await getAndIncrementQueuePosition(ctx, chatroom);

    const { taskId } = await createTaskUsecase(ctx, {
      chatroomId: args.chatroomId,
      createdBy: args.createdBy,
      content: args.content,
      forceStatus: 'pending',
      sourceMessageId: args.sourceMessageId,
      queuePosition,
      startInNewSession: args.startInNewSession,
    });

    return { taskId, status: 'pending', queuePosition };
  },
});

export const updateTaskStartInNewSession = mutation({
  args: { ...SessionIdArg, taskId: v.id('chatroom_tasks'), startInNewSession: v.boolean() },
  handler: async (ctx, args) => {
    const task = await ctx.db.get('chatroom_tasks', args.taskId);
    if (!task) throw new Error('Task not found');
    await requireChatroomAccess(ctx, args.sessionId, task.chatroomId);
    if (task.status !== 'pending') throw new Error('Only pending tasks can be updated');

    // Compatibility adapter: the scalar boolean is rewritten through a complete
    // envelope read/transform/write. Mode, preset, and phase are preserved; only
    // the session policy changes. The scalar columns are projections of the new
    // envelope, never independent policy.
    const current = normalizePersistedTaskEnvelope(task);
    const next = withTaskEnvelopeSessionPolicy(
      current,
      args.startInNewSession ? 'new' : 'continue'
    );

    const projection = deriveTaskPolicyProjection(next);
    await ctx.db.patch('chatroom_tasks', args.taskId, {
      ...projection,
      updatedAt: Date.now(),
    });

    // Mirror the policy onto the message-level marker so the timeline and the
    // history surfaces cannot disagree with the delivered task.
    if (task.sourceMessageId) {
      const source = await ctx.db.get('chatroom_messages', task.sourceMessageId);
      if (source && source.chatroomId === task.chatroomId && startsPage(source)) {
        await ctx.db.patch('chatroom_messages', source._id, {
          startInNewSession: projection.startInNewSession ? true : undefined,
        });
      }
    }

    const updatedTask = await ctx.db.get('chatroom_tasks', args.taskId);
    if (updatedTask) {
      await writeWorkspaceTaskInboxEvent(ctx, WorkspaceTaskInboxEventType.TaskUpdated, updatedTask);
      await writeMachineTaskChange(ctx, {
        previous: task,
        next: updatedTask,
        origin: 'ingress',
      });
    }
  },
});

/**
 * Result of a redelivery request. The task `updatedAt` bump and the active-header
 * sync re-emit the placement-derived status feed.
 */
export interface RedeliverTaskResult {
  taskId: Id<'chatroom_tasks'>;
  updatedAt: number;
}

/**
 * Re-emits a stuck task through the placement-derived `daemon.taskStatus.listActive`
 * feed by bumping `updatedAt` and syncing the active-task header.
 */
export const redeliverTask = mutation({
  args: {
    ...SessionIdArg,
    taskId: v.id('chatroom_tasks'),
  },
  handler: async (ctx, args): Promise<RedeliverTaskResult> => {
    const task = await ctx.db.get('chatroom_tasks', args.taskId);
    if (!task) throw new Error('Task not found');
    await requireChatroomAccess(ctx, args.sessionId, task.chatroomId);
    if (task.status !== 'pending' && task.status !== 'acknowledged') {
      throw new Error('Only pending or acknowledged tasks can be redelivered');
    }

    await ctx.db.patch('chatroom_tasks', task._id, { updatedAt: Date.now() });
    const refreshedTask = await ctx.db.get('chatroom_tasks', task._id);
    if (!refreshedTask) throw new Error('Task disappeared during redelivery');
    await syncActiveTaskHeader(ctx, refreshedTask);
    await writeMachineTaskChange(ctx, {
      previous: task,
      next: refreshedTask,
      origin: 'ingress',
    });
    return { taskId: task._id, updatedAt: refreshedTask.updatedAt };
  },
});

/**
 * Claims a task for a role (pending → acknowledged).
 *
 * Non-pending tasks assigned to the claiming role are idempotent re-claims:
 * the daemon owns task-state consistency, so a re-delivery may find the task
 * already acknowledged or in_progress (e.g. claimed by another local delivery
 * path) and must not fail — it receives the task unchanged.
 */
export const claimTask = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    role: v.string(),
    taskId: v.optional(v.id('chatroom_tasks')),
  },
  handler: async (ctx, args) => {
    // Validate session and check chatroom access (chatroom not needed)
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);

    // A room that still owes the previous team's stop cannot hand work to an
    // old process, including an idempotent re-claim of an already-held task.
    await assertTeamSwitchStopComplete(ctx, args.chatroomId);

    // For every role with a machine placement the daemon owns the claim: it
    // claims locally and publishes a task projection fact. Only the custom
    // role path without a placement still claims through this mutation.
    const placement = await resolveRolePlacement(ctx, {
      chatroomId: args.chatroomId,
      role: args.role,
    });
    if (placement !== null) {
      throw new ConvexError({
        code: 'TASK_CLAIM_DAEMON_OWNED',
        message: 'Task claims for placed roles are owned by the daemon task projection',
      });
    }

    const rawChatroom = await ctx.db.get('chatroom_rooms', args.chatroomId);
    if (!rawChatroom) {
      throw new Error('Chatroom not found');
    }
    const chatroom = await withActiveTeamStructure(ctx, rawChatroom);

    const normalizedRole = args.role.toLowerCase();
    const normalizedEntryPoint = (getTeamEntryPoint(chatroom) ?? 'builder').toLowerCase();
    const isRelevantForRole = (task: { assignedTo?: string | undefined; createdBy: string }) => {
      if (task.assignedTo) {
        return task.assignedTo.toLowerCase() === normalizedRole;
      }
      return normalizedRole === normalizedEntryPoint;
    };

    let pendingTask;
    if (args.taskId) {
      pendingTask = await ctx.db.get('chatroom_tasks', args.taskId);
      if (!pendingTask) {
        throw new Error('Task not found');
      }
      if (pendingTask.chatroomId !== args.chatroomId) {
        throw new Error('Task does not belong to this chatroom');
      }
      if (pendingTask.status === 'acknowledged' || pendingTask.status === 'in_progress') {
        if (pendingTask.assignedTo?.toLowerCase() === normalizedRole) {
          return {
            taskId: pendingTask._id,
            content: normalizeMarkdownContent(pendingTask.content),
          };
        }
        throw new Error(
          `Task is not claimable by role ${args.role} (assigned to ${pendingTask.assignedTo ?? 'nobody'})`
        );
      }
      if (pendingTask.status !== 'pending') {
        throw new Error(`Task must be pending to claim (current status: ${pendingTask.status})`);
      }
      if (!isRelevantForRole(pendingTask)) {
        throw new Error(`Task is not claimable by role ${args.role}`);
      }
    } else {
      // Legacy behavior: find a pending task relevant for this role.
      const pendingTasks = await ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', args.chatroomId).eq('status', 'pending')
        )
        .collect();

      pendingTask = pendingTasks
        .filter(isRelevantForRole)
        .sort((a, b) => a.queuePosition - b.queuePosition)[0];

      if (!pendingTask) {
        throw new Error('No pending task to claim');
      }
    }

    await acknowledgePendingTask(ctx, {
      chatroomId: args.chatroomId,
      role: args.role,
      pendingTask,
    });

    return { taskId: pendingTask._id, content: normalizeMarkdownContent(pendingTask.content) };
  },
});

/**
 * Marks a task as in_progress when an agent reads it.
 * This is the primary way to transition a task from acknowledged → in_progress.
 *
 * Business logic is delegated to the readTask usecase in src/domain/usecase/task/.
 */
export const readTask = mutation({
  args: singleTaskMutationArgs,
  handler: async (ctx, args) => {
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    const task = await ctx.db.get('chatroom_tasks', args.taskId);
    const backlogChatroomId = await requireTaskBacklogChatroom(
      ctx,
      args.sessionId,
      args.chatroomId,
      task ? [task] : []
    );
    return readTaskUsecase(ctx, {
      chatroomId: args.chatroomId,
      role: args.role,
      taskId: args.taskId,
      backlogChatroomId,
    });
  },
});

/**
 * Returns the task view for the daemon CLI gateway without a status change.
 * The daemon applies the start transition locally and projects it.
 */
export const getTaskReadView = query({
  args: singleTaskMutationArgs,
  handler: async (ctx, args) => {
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    const task = await ctx.db.get('chatroom_tasks', args.taskId);
    const backlogChatroomId = await requireTaskBacklogChatroom(
      ctx,
      args.sessionId,
      args.chatroomId,
      task ? [task] : []
    );
    return getTaskReadViewUsecase(ctx, {
      chatroomId: args.chatroomId,
      role: args.role,
      taskId: args.taskId,
      backlogChatroomId,
    });
  },
});

/** Completes a specific task by ID, requiring force for active tasks. */
export const completeTaskById = mutation({
  args: {
    ...SessionIdArg,
    taskId: v.id('chatroom_tasks'),
    force: v.optional(v.boolean()),
    /**
     * Complete the task directly in Convex and send no machine command.
     * Valid only for `acknowledged` tasks. Omitted keeps placement routing:
     * an online placed machine receives one `task_complete` command; an
     * offline or unplaced role completes directly.
     */
    direct: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const task = await ctx.db.get('chatroom_tasks', args.taskId);
    if (!task) {
      throw new Error('Task not found');
    }

    // Validate session and check chatroom access (chatroom not needed)
    await requireChatroomAccess(ctx, args.sessionId, task.chatroomId);

    // For active tasks (pending, in_progress, acknowledged), require force flag
    if (
      task.status === 'pending' ||
      task.status === 'in_progress' ||
      task.status === 'acknowledged'
    ) {
      if (!args.force) {
        throw new Error(`Task is ${task.status}. Use --force to complete an active task.`);
      }

      if (args.direct === true) {
        // The Close All Acknowledged exception: write completion here and
        // send no machine command. Keep the exception to acknowledged tasks
        // so a stale UI selection cannot close in-progress work.
        if (task.status !== 'acknowledged') {
          throw new ConvexError({
            code: 'INVALID_TASK_STATUS',
            message: 'Direct completion is only valid for acknowledged tasks',
          });
        }
      } else {
        const placement = task.assignedTo
          ? await resolveRolePlacement(ctx, {
              chatroomId: task.chatroomId,
              role: task.assignedTo,
            })
          : null;
        let machineOnline = false;
        if (placement !== null) {
          const machineStatus = await ctx.db
            .query('chatroom_machineStatus')
            .withIndex('by_machineId', (q) => q.eq('machineId', placement.machineId))
            .first();
          machineOnline = machineStatus?.status === 'online';
        }

        // The daemon owns completion for a placed role while its machine is online:
        // it completes locally and projects `completed` with `completedAt`.
        // A machine with no live daemon cannot apply the action, so Convex completes
        // the task directly and the machine stream receives a task_change delete.
        // Only the custom-role path without a placement and an offline machine
        // reach the direct completion below.
        if (placement !== null && machineOnline) {
          await enqueueMachineCommand(ctx, {
            machineId: placement.machineId,
            command: {
              type: 'task_complete',
              chatroomId: task.chatroomId,
              role: placement.role,
              taskId: task._id,
            },
          });
          return { success: true, taskId: args.taskId, wasForced: true };
        }
      }

      // Use FSM for transition. This direct completion covers an explicit
      // `direct: true` call, a custom role with no placement, and a placed role
      // whose machine has no live daemon.
      // Pass skipAgentStatusUpdate=true to suppress the task.completed event and participant
      // status patch. The agent process may still be running — it will update its own status
      // naturally when it calls get-next-task (→ agent.waiting) or crashes (→ agent.exited).
      // Emitting agent status events here would mislead the UI.
      // Only a user-origin task keeps automatic promotion on the direct path;
      // an agent-origin completion leaves promotion to the next trigger.
      // Do not set skipWorkspaceTaskInbox: its header sync removes the slim
      // active-task header row that daemon.taskStatus.listActive reads.
      // autoPromoteUnplacedRoom returns daemon_owned for a placed room, so a
      // placed room promotes nothing after a direct close.
      await transitionTask(ctx, args.taskId, 'completed', 'completeTaskById', undefined, {
        skipAgentStatusUpdate: true,
        skipAutoPromotion: task.createdBy !== 'user',
      } satisfies TransitionTaskOptions);

      // Log force completion (suppress during testing)
      if (process.env.NODE_ENV !== 'test') {
        console.warn(
          `[Force Complete] Task ${args.taskId} force-completed from ${task.status}. ` +
            `Content: "${task.content.substring(0, 50)}${task.content.length > 50 ? '...' : ''}"`
        );
      }

      // Queue promotion for a placed room is daemon-owned: the force-complete
      // routes through the daemon, which requests promotion after the local
      // completion. The direct transition above runs the guarded helper, which
      // returns `daemon_owned` for a placed room.
      return { success: true, taskId: args.taskId, wasForced: true };
    }

    throw new Error(
      `Cannot complete task with status: ${task.status}. Only pending, in_progress, and acknowledged tasks can be completed.`
    );
  },
});

/** Lists tasks in a chatroom, optionally filtered by status and sorted by priority or queue position. */
export const listTasks = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    statusFilter: v.optional(
      v.union(
        v.literal('pending'),
        v.literal('in_progress'),
        v.literal('active'), // pending + acknowledged + in_progress
        v.literal('all') // all active (not historical)
      )
    ),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    // Validate session and check chatroom access (chatroom not needed)
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);

    let tasks;

    // Use by_chatroom_status index for all filters to avoid full table scans.
    if (args.statusFilter && args.statusFilter !== 'active' && args.statusFilter !== 'all') {
      // Single concrete statuses (pending, in_progress)
      tasks = await ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', args.chatroomId).eq(
            'status',
            // At this branch, statusFilter is a concrete DB status (not a virtual filter like
            // 'active' or 'all'). The cast is safe — TypeScript cannot infer the subtype
            // relationship between the statusFilter union and the schema status union.
            args.statusFilter as 'pending' | 'in_progress'
          )
        )
        .collect();
    } else if (args.statusFilter === 'active') {
      // Active = pending + acknowledged + in_progress (3 indexed queries)
      const [pending, acknowledged, inProgress] = await Promise.all([
        ctx.db
          .query('chatroom_tasks')
          .withIndex('by_chatroom_status', (q) =>
            q.eq('chatroomId', args.chatroomId).eq('status', 'pending')
          )
          .collect(),
        ctx.db
          .query('chatroom_tasks')
          .withIndex('by_chatroom_status', (q) =>
            q.eq('chatroomId', args.chatroomId).eq('status', 'acknowledged')
          )
          .collect(),
        ctx.db
          .query('chatroom_tasks')
          .withIndex('by_chatroom_status', (q) =>
            q.eq('chatroomId', args.chatroomId).eq('status', 'in_progress')
          )
          .collect(),
      ]);
      tasks = [...pending, ...acknowledged, ...inProgress];
    } else if (args.statusFilter === 'all') {
      // 'all' = everything except completed
      // Include active statuses + deprecated statuses that may exist in old records
      const [pending, acknowledged, inProgress, closed, backlog, pendingReview, backlogAck] =
        await Promise.all([
          ctx.db
            .query('chatroom_tasks')
            .withIndex('by_chatroom_status', (q) =>
              q.eq('chatroomId', args.chatroomId).eq('status', 'pending')
            )
            .collect(),
          ctx.db
            .query('chatroom_tasks')
            .withIndex('by_chatroom_status', (q) =>
              q.eq('chatroomId', args.chatroomId).eq('status', 'acknowledged')
            )
            .collect(),
          ctx.db
            .query('chatroom_tasks')
            .withIndex('by_chatroom_status', (q) =>
              q.eq('chatroomId', args.chatroomId).eq('status', 'in_progress')
            )
            .collect(),
          // Deprecated statuses — include for backward compatibility
          ctx.db
            .query('chatroom_tasks')
            .withIndex('by_chatroom_status', (q) =>
              q.eq('chatroomId', args.chatroomId).eq('status', 'closed')
            )
            .collect(),
          ctx.db
            .query('chatroom_tasks')
            .withIndex('by_chatroom_status', (q) =>
              q.eq('chatroomId', args.chatroomId).eq('status', 'backlog')
            )
            .collect(),
          ctx.db
            .query('chatroom_tasks')
            .withIndex('by_chatroom_status', (q) =>
              q.eq('chatroomId', args.chatroomId).eq('status', 'pending_user_review')
            )
            .collect(),
          ctx.db
            .query('chatroom_tasks')
            .withIndex('by_chatroom_status', (q) =>
              q.eq('chatroomId', args.chatroomId).eq('status', 'backlog_acknowledged')
            )
            .collect(),
        ]);
      tasks = [
        ...pending,
        ...acknowledged,
        ...inProgress,
        ...closed,
        ...backlog,
        ...pendingReview,
        ...backlogAck,
      ];
    } else {
      // No filter specified — return ALL tasks including completed.
      // Use by_chatroom_queue for ordered scan (bounded by limit below).
      tasks = await ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom_queue', (q) => q.eq('chatroomId', args.chatroomId))
        .collect();
    }

    // Sort by queuePosition for all task types
    tasks.sort((a, b) => a.queuePosition - b.queuePosition);

    // Apply limit (capped at MAX_TASK_LIST_LIMIT)
    const limit = args.limit ? Math.min(args.limit, MAX_TASK_LIST_LIMIT) : MAX_TASK_LIST_LIMIT;
    const limited = tasks.slice(0, limit);

    const backlogChatroomId = await requireTaskBacklogChatroom(
      ctx,
      args.sessionId,
      args.chatroomId,
      limited
    );

    // Enrich tasks with source message attachments where available
    return Promise.all(
      limited.map(async (task) => {
        if (!task.sourceMessageId) return withMarkdownContent(task);
        const attachments = await fetchTaskSourceAttachments(ctx, task, { backlogChatroomId });
        if (Object.keys(attachments).length === 0) return withMarkdownContent(task);
        return { ...withMarkdownContent(task), ...attachments };
      })
    );
  },
});

/** Returns all active (pending, acknowledged, in_progress) tasks in a chatroom, sorted by queue position. */
export const listActiveTasks = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    // Validate session and check chatroom access
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);

    // Get active tasks using the by_chatroom_status index to avoid full table scans
    const [pendingTasks, acknowledgedTasks, inProgressTasks] = await Promise.all([
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', args.chatroomId).eq('status', 'pending')
        )
        .collect(),
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', args.chatroomId).eq('status', 'acknowledged')
        )
        .collect(),
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', args.chatroomId).eq('status', 'in_progress')
        )
        .collect(),
    ]);
    const tasks = [...pendingTasks, ...acknowledgedTasks, ...inProgressTasks];

    // Sort by queuePosition for active queue items
    tasks.sort((a, b) => a.queuePosition - b.queuePosition);

    // Apply limit if specified
    if (args.limit) {
      return tasks.slice(0, args.limit).map(withMarkdownContent);
    }

    return tasks.map(withMarkdownContent);
  },
});

/** Returns completed tasks in a chatroom, sorted by most recently updated. */
export const listArchivedTasks = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    // Validate session and check chatroom access
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);

    // Get completed tasks using the by_chatroom_status index to avoid a full table scan
    const tasks = await ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom_status', (q) =>
        q.eq('chatroomId', args.chatroomId).eq('status', 'completed')
      )
      .collect();

    // Sort by updatedAt descending (most recently updated first)
    tasks.sort((a, b) => b.updatedAt - a.updatedAt);

    // Apply limit if specified
    if (args.limit) {
      return tasks.slice(0, args.limit).map(withMarkdownContent);
    }

    return tasks.map(withMarkdownContent);
  },
});

/** Returns the current in_progress or pending task for a chatroom. */
export const getActiveTask = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
  },
  handler: async (ctx, args) => {
    // Validate session and check chatroom access (chatroom not needed)
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);

    // First check for in_progress
    const inProgress = await ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom_status', (q) =>
        q.eq('chatroomId', args.chatroomId).eq('status', 'in_progress')
      )
      .first();

    if (inProgress) {
      return withMarkdownContent(inProgress);
    }

    // Then check for pending
    const pending = await ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom_status', (q) =>
        q.eq('chatroomId', args.chatroomId).eq('status', 'pending')
      )
      .first();

    return pending ? withMarkdownContent(pending) : null;
  },
});

/**
 * Promotes the oldest queued message in a chatroom.
 *
 * The daemon owns the promotion decision. When the room entry point has a
 * machine placement, this mutation enqueues one `task_promote` action on that
 * machine's action stream and returns `promotion_requested`. The daemon then
 * checks its durable store and calls `promoteNextTaskForDaemon` when the room
 * shows no active task.
 *
 * Custom-role rooms have no daemon and keep the legacy guarded synchronous
 * path.
 */
export const promoteNextTask = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
  },
  handler: async (ctx, args) => {
    // Validate session and check chatroom access (chatroom not needed)
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);

    const rawChatroom = await ctx.db.get('chatroom_rooms', args.chatroomId);
    const chatroom = rawChatroom ? await withActiveTeamStructure(ctx, rawChatroom) : null;
    const entryPoint = getTeamEntryPoint(chatroom ?? {});
    const placement = entryPoint
      ? await resolveRolePlacement(ctx, { chatroomId: args.chatroomId, role: entryPoint })
      : null;

    if (placement !== null) {
      await enqueueMachineCommand(ctx, {
        machineId: placement.machineId,
        command: { type: 'task_promote', chatroomId: args.chatroomId },
      });
      return { promoted: false, reason: 'promotion_requested', taskId: null };
    }

    // Legacy custom-role path: the shared usecase guards the room-wide active
    // task record, so an active task blocks promotion.
    const result = await promoteNextTaskUsecase(args.chatroomId, makePromoteNextTaskDeps(ctx));

    return result.promoted
      ? { promoted: true, reason: 'success', taskId: result.promoted }
      : { promoted: false, reason: result.reason, taskId: null };
  },
});

/**
 * Daemon-callable ingress promotion: promotes the oldest queued message in a
 * room to a pending task.
 *
 * The shared usecase guards the room: it returns `active_task_exists` when any
 * machine holds an active task. The daemon pre-checks its local durable store
 * as a cheap filter; Convex stays authoritative across machines. Only the room
 * owner's machine may call it.
 */
export const promoteNextTaskForDaemon = mutation({
  args: {
    ...SessionIdArg,
    machineId: v.string(),
    chatroomId: v.id('chatroom_rooms'),
  },
  handler: async (ctx, args) => {
    const auth = await requireMachineOwner(ctx, args.sessionId, args.machineId);
    const scope = await authorizeRoomOwnerMachine(ctx, {
      actorUserId: auth.userId,
      machineId: args.machineId,
      chatroomId: args.chatroomId,
    });
    if (scope === null) {
      throw new ConvexError({
        code: 'NOT_AUTHORIZED',
        message: 'Not authorized to promote work in this chatroom',
      });
    }
    const result = await promoteNextTaskUsecase(args.chatroomId, makePromoteNextTaskDeps(ctx));

    return result.promoted
      ? { promoted: true, reason: 'success', taskId: result.promoted }
      : { promoted: false, reason: result.reason, taskId: null };
  },
});

/** Returns queue health status including active task presence, queued count, and promotion eligibility. */
export const checkQueueHealth = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
  },
  handler: async (ctx, args) => {
    // Validate session and check chatroom access (chatroom not needed)
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);

    // Match the manual promotion guard: every active task status blocks recovery.
    const [hasActiveTask, firstQueuedMessage, allAgentsWaiting] = await Promise.all([
      hasActiveTaskFromSource(ctx, args.chatroomId),
      ctx.db
        .query('chatroom_messageQueue')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId))
        .first(),
      areAllAgentsWaiting(ctx, args.chatroomId),
    ]);

    // Check for queued messages (from chatroom_messageQueue, not tasks).
    // Only existence is needed, so the indexed lookup uses .first().
    const hasQueuedTasks = firstQueuedMessage !== null;
    // needsPromotion is a UI hint for the manual promote button only.
    // The daemon owns automatic promotion after terminal transitions.
    // Agent readiness remains diagnostic; explicit manual recovery uses occupancy only.
    const needsPromotion = needsManualQueuePromotion({
      hasActiveTask,
      hasQueuedMessages: hasQueuedTasks,
    });

    return {
      hasActiveTask,
      queuedCount: firstQueuedMessage ? 1 : 0, // Approximate — exact count not needed for health check
      allAgentsReady: allAgentsWaiting,
      needsPromotion,
    };
  },
});

/** Returns task counts grouped by status for a chatroom. */
export const getTaskCounts = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
  },
  handler: async (ctx, args) => {
    // Validate session and check chatroom access (chatroom not needed)
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);

    // Try materialized counts first (single doc read instead of 7 queries)
    const materializedCounts = await ctx.db
      .query('chatroom_taskCounts')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId))
      .first();

    if (materializedCounts) {
      // Cross-check queueSize against actual queue records to prevent stale notices.
      const firstQueuedMessage = await ctx.db
        .query('chatroom_messageQueue')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId))
        .first();
      const actualHasQueued = firstQueuedMessage !== null;
      const queueCount = actualHasQueued ? Math.max(materializedCounts.queueSize, 1) : 0;

      // Cross-check active counters when materialized says busy (read-only; mutations heal on send).
      const activeCounts = hasActiveTaskFromMaterializedCounts(materializedCounts)
        ? resolveActiveCountsForRead(
            materializedCounts,
            await countActiveTasksFromSource(ctx, args.chatroomId)
          )
        : {
            pending: materializedCounts.pending,
            acknowledged: materializedCounts.acknowledged,
            inProgress: materializedCounts.inProgress,
          };

      return {
        pending: activeCounts.pending,
        acknowledged: activeCounts.acknowledged,
        in_progress: activeCounts.inProgress,
        queued: queueCount,
        backlog: materializedCounts.backlogCount,
        pendingUserReview: materializedCounts.pendingReviewCount,
        completed: materializedCounts.completed,
      };
    }

    // Fallback: compute counts from source tables (migration safety)
    const [pendingTasks, acknowledgedTasks, inProgressTasks, completedTasks] = await Promise.all([
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', args.chatroomId).eq('status', 'pending')
        )
        .collect(),
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', args.chatroomId).eq('status', 'acknowledged')
        )
        .collect(),
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', args.chatroomId).eq('status', 'in_progress')
        )
        .collect(),
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', args.chatroomId).eq('status', 'completed')
        )
        .collect(),
    ]);

    const queuedMessages = await ctx.db
      .query('chatroom_messageQueue')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId))
      .collect();

    const [backlogItems, pendingUserReviewItems] = await Promise.all([
      ctx.db
        .query('chatroom_backlog')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', args.chatroomId).eq('status', 'backlog')
        )
        .collect(),
      ctx.db
        .query('chatroom_backlog')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', args.chatroomId).eq('status', 'pending_user_review')
        )
        .collect(),
    ]);

    return {
      pending: pendingTasks.length,
      acknowledged: acknowledgedTasks.length,
      in_progress: inProgressTasks.length,
      queued: queuedMessages.length,
      backlog: backlogItems.length,
      pendingUserReview: pendingUserReviewItems.length,
      completed: completedTasks.length,
    };
  },
});

/** Returns pending, acknowledged, and in_progress tasks relevant to a role, or a typed status response. */
export const getPendingTasksForRole = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    role: v.string(),
    connectionId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    try {
      // Validate session and check chatroom access
      const { chatroom: authorizedChatroom } = await requireChatroomAccess(
        ctx,
        args.sessionId,
        args.chatroomId
      );
      const chatroom = await withActiveTeamStructure(ctx, authorizedChatroom);

      // Check for superseded connection before processing tasks
      if (args.connectionId) {
        const participant = await ctx.db
          .query('chatroom_participants')
          .withIndex('by_chatroom_and_role', (q) =>
            q.eq('chatroomId', args.chatroomId).eq('role', args.role)
          )
          .unique();

        if (participant?.connectionId && participant.connectionId !== args.connectionId) {
          return {
            type: 'superseded' as const,
            newConnectionId: participant.connectionId,
          };
        }
      }

      // Check the connection-close-request LIST for a live request targeting THIS connection.
      if (args.connectionId) {
        const connectionId = args.connectionId;
        const closeRequest = await ctx.db
          .query('chatroom_connectionCloseRequests')
          .withIndex('by_chatroom_role_connection', (q) =>
            q
              .eq('chatroomId', args.chatroomId)
              .eq('role', args.role)
              .eq('connectionId', connectionId)
          )
          .first();
        if (closeRequest && closeRequest.expiresAt > Date.now()) {
          return {
            type: 'connection_closed' as const,
            reason: closeRequest.reason,
          };
        }
      }

      // Determine the entry point role for user messages
      const entryPoint = getTeamEntryPoint(chatroom);
      const normalizedRole = args.role.toLowerCase();
      const normalizedEntryPoint = entryPoint?.toLowerCase();

      // Helper to check if a task is relevant for this role
      const isRelevantForRole = (task: { assignedTo?: string | undefined; createdBy: string }) => {
        if (task.assignedTo) {
          return task.assignedTo.toLowerCase() === normalizedRole;
        }
        if (task.createdBy === 'user') {
          return normalizedRole === normalizedEntryPoint;
        }
        return normalizedRole === normalizedEntryPoint;
      };

      // Get all pending tasks
      const pendingTasks = await ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', args.chatroomId).eq('status', 'pending')
        )
        .collect();

      // Also get acknowledged tasks for recovery
      // An acknowledged task may be orphaned if the agent that claimed it died
      const acknowledgedTasks = await ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', args.chatroomId).eq('status', 'acknowledged')
        )
        .collect();

      // Also get in_progress tasks for recovery
      // If an agent died mid-task, the task remains in_progress.
      // Returning it here allows the recovered agent to resume work
      // without losing context or requiring manual intervention.
      const inProgressTasks = await ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', args.chatroomId).eq('status', 'in_progress')
        )
        .collect();

      // Filter for tasks relevant to this role
      const relevantPending = pendingTasks.filter(isRelevantForRole);
      const relevantAcknowledged = acknowledgedTasks.filter(isRelevantForRole);
      const relevantInProgress = inProgressTasks.filter(isRelevantForRole);

      // Combine: pending first, then acknowledged, then in_progress
      // Priority order ensures fresh tasks are picked up before resuming in-flight ones
      const relevantTasks = [...relevantPending, ...relevantAcknowledged, ...relevantInProgress];

      // Sort by queuePosition (oldest first)
      relevantTasks.sort((a, b) => a.queuePosition - b.queuePosition);

      // Check for grace period on acknowledged tasks
      if (relevantTasks.length > 0 && relevantTasks[0].status === 'acknowledged') {
        const task = relevantTasks[0];
        const acknowledgedAt = task.acknowledgedAt ?? task._creationTime;
        const elapsedMs = Date.now() - acknowledgedAt;

        if (elapsedMs < RECOVERY_GRACE_PERIOD_MS) {
          const remainingMs = RECOVERY_GRACE_PERIOD_MS - elapsedMs;
          return {
            type: 'grace_period' as const,
            taskId: task._id as string,
            remainingMs,
          };
        }
      }

      // No tasks found
      if (relevantTasks.length === 0) {
        return { type: 'no_tasks' as const };
      }

      // For each task, get the source message if available
      const tasksWithMessages = await Promise.all(
        relevantTasks.map(async (task) => {
          let message = null;
          if (task.sourceMessageId) {
            message = await ctx.db.get('chatroom_messages', task.sourceMessageId);
          }
          return { task: withMarkdownContent(task), message };
        })
      );

      return { type: 'tasks' as const, tasks: tasksWithMessages };
    } catch (error) {
      if (error instanceof ConvexError) {
        const data = error.data as BackendError;
        // Scope/auth refusals must reach the caller as thrown errors, not as a soft result.
        if (data.code === 'ACCESS_DENIED' || data.code === 'AUTH_FAILED') {
          throw error;
        }
        const isFatal = !NON_FATAL_ERROR_CODES.includes(data.code);
        return {
          type: 'error' as const,
          code: data.code,
          message: data.message,
          fatal: isFatal,
        };
      }
      // Unknown error — treat as fatal
      return {
        type: 'error' as const,
        code: 'SESSION_INVALID' as BackendErrorCode,
        message: (error as Error).message || 'Unknown error',
        fatal: true,
      };
    }
  },
});

/** Fetches multiple tasks by ID, enforcing chatroom-level access control. */
export const getTasksByIds = query({
  args: {
    ...SessionIdArg,
    taskIds: v.array(v.id('chatroom_tasks')),
  },
  handler: async (ctx, args) => {
    const auth = await getSession(ctx, args.sessionId);
    if (!auth) {
      return [];
    }

    // Fetch tasks by ID first, then enforce chatroom-level access before returning data.
    const fetchedTasks = (
      await Promise.all(args.taskIds.map((taskId) => ctx.db.get('chatroom_tasks', taskId)))
    ).filter((task): task is NonNullable<typeof task> => task !== null);

    const uniqueChatroomIds = [...new Set(fetchedTasks.map((task) => task.chatroomId))];
    const allowedChatroomIds = new Set<string>();
    await Promise.all(
      uniqueChatroomIds.map(async (chatroomId) => {
        try {
          await requireChatroomAccess(ctx, args.sessionId, chatroomId);
          allowedChatroomIds.add(chatroomId);
        } catch {
          // Skip unauthorized chatrooms instead of leaking task details.
        }
      })
    );

    return fetchedTasks
      .filter((task) => allowedChatroomIds.has(task.chatroomId))
      .map((task) => ({
        _id: task._id,
        content: normalizeMarkdownContent(task.content),
        status: task.status,
        createdAt: task.createdAt,
        createdBy: task.createdBy,
        syncFailure: task.syncFailure,
      }));
  },
});

/** Returns a single task by ID, verifying it belongs to the specified chatroom. */
export const getTask = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    taskId: v.id('chatroom_tasks'),
  },
  handler: async (ctx, args) => {
    // Validate session and chatroom access
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);

    // Fetch the task directly by ID
    const task = await ctx.db.get('chatroom_tasks', args.taskId);
    if (!task) {
      return null;
    }

    // Verify task belongs to the specified chatroom
    if (task.chatroomId !== args.chatroomId) {
      return null;
    }

    return {
      _id: task._id,
      content: normalizeMarkdownContent(task.content),
      status: task.status,
      createdAt: task.createdAt,
      createdBy: task.createdBy,
      syncFailure: task.syncFailure,
    };
  },
});

/** Returns the configured task count and list limits. */
export const getTaskLimits = query({
  args: {},
  handler: async () => {
    return {
      maxActiveTasks: MAX_ACTIVE_TASKS,
      maxTaskListLimit: MAX_TASK_LIST_LIMIT,
    };
  },
});

/** Returns completed tasks in a chatroom, filtered by date range. */
export const listHistoricalTasks = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    from: v.optional(v.number()), // epoch ms, defaults to 30 days ago
    to: v.optional(v.number()), // epoch ms, defaults to now
    status: v.optional(v.literal('completed')), // omit = completed
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    // Validate session
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);

    const now = Date.now();
    const fromMs = args.from ?? now - 30 * 24 * 60 * 60 * 1000; // 30 days ago
    const toMs = args.to ?? now;

    let tasks = await ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom_status', (q) =>
        q.eq('chatroomId', args.chatroomId).eq('status', 'completed')
      )
      .collect();

    // Apply date range filter (use completedAt if available, fall back to updatedAt)
    tasks = tasks.filter((t) => {
      const ts = t.completedAt ?? t.updatedAt;
      return ts >= fromMs && ts <= toMs;
    });

    // Sort by completedAt/updatedAt descending (most recent first)
    tasks.sort((a, b) => {
      const aTs = a.completedAt ?? a.updatedAt;
      const bTs = b.completedAt ?? b.updatedAt;
      return bTs - aTs;
    });

    const limit = args.limit ? Math.min(args.limit, MAX_TASK_LIST_LIMIT) : MAX_TASK_LIST_LIMIT;
    return tasks.slice(0, limit).map(withMarkdownContent);
  },
});
