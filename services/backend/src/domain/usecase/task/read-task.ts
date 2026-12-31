/**
 * read-task usecase
 *
 * Business logic for reading a task and, for a custom role without a
 * placement, transitioning it from pending/acknowledged to in_progress.
 *
 * This usecase encapsulates:
 *   1. Task retrieval and validation
 *   2. The task view (content and source-message attachments)
 *   3. The in_progress transition for a custom role
 *
 * ## Callers
 *
 *   - tasks.ts readTask mutation (custom-role path)
 *   - tasks.ts getTaskReadView query (daemon CLI gateway path)
 *
 * ## Design
 *
 * The daemon owns the status of every role it is placed for. A placed role
 * reads its task through the daemon gateway, which applies the start
 * transition locally and projects it. The backend retires the status
 * transition for a placed role and keeps it for the custom-role path.
 */

import {
  fetchTaskSourceAttachments,
  type TaskSourceAttachments,
} from './fetch-task-source-attachments';
import { transitionTask } from './transition-task';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { normalizeMarkdownContent } from '../../entities/markdown-content';
import { resolveRolePlacement } from '../agent/get-role-placement';

// ============================================================================
// TYPES
// ============================================================================

export interface ReadTaskArgs {
  chatroomId: Id<'chatroom_rooms'>;
  role: string;
  taskId: Id<'chatroom_tasks'>;
  backlogChatroomId?: Id<'chatroom_rooms'> | null | undefined;
}

/** Task statuses a read can return; any other status is rejected. */
const READABLE_TASK_STATUSES = ['pending', 'acknowledged', 'in_progress'] as const;

export type ReadableTaskStatus = (typeof READABLE_TASK_STATUSES)[number];

function isReadableStatus(status: string): status is ReadableTaskStatus {
  return (READABLE_TASK_STATUSES as readonly string[]).includes(status);
}

export interface ReadTaskResult {
  taskId: Id<'chatroom_tasks'>;
  content: string;
  status: ReadableTaskStatus;
  attachedBacklogItems?:
    | {
        id: string;
        content: string;
        status: string;
      }[]
    | undefined;
  attachedSnippets?:
    | {
        reference: string;
        fileSource: string;
        selectedContent: string;
      }[]
    | undefined;
  attachedCodesketches?: TaskSourceAttachments['attachedCodesketches'];
  attachedTasks?:
    | {
        _id: string;
        content: string;
        status: string;
      }[]
    | undefined;
  attachedMessages?: TaskSourceAttachments['attachedMessages'];
}

/** One validated task row with the status a read can return. */
interface ReadableTask {
  taskId: Id<'chatroom_tasks'>;
  chatroomId: Id<'chatroom_rooms'>;
  content: string;
  status: ReadableTaskStatus;
  sourceMessageId?: Id<'chatroom_messages'> | undefined;
}

// ============================================================================
// USECASE
// ============================================================================

/** Validates task scope and returns the readable task row; throws on any refusal. */
async function loadReadableTask(
  ctx: Pick<QueryCtx, 'db'>,
  args: ReadTaskArgs
): Promise<ReadableTask> {
  const { chatroomId, role, taskId } = args;

  const task = await ctx.db.get('chatroom_tasks', taskId);
  if (!task) {
    throw new Error(`Task ${taskId} not found`);
  }
  if (task.chatroomId !== chatroomId) {
    throw new Error('Task does not belong to this chatroom');
  }
  // Role casing is ignored: a handoff may use a different casing.
  if (task.assignedTo && task.assignedTo.toLowerCase() !== role.toLowerCase()) {
    throw new Error(`Task is assigned to ${task.assignedTo}, not ${role}`);
  }
  if (!isReadableStatus(task.status)) {
    throw new Error(
      `Task status '${task.status}' is not readable; expected 'pending', 'acknowledged', or 'in_progress'`
    );
  }
  return {
    taskId,
    chatroomId: task.chatroomId,
    content: task.content,
    status: task.status,
    ...(task.sourceMessageId === undefined ? {} : { sourceMessageId: task.sourceMessageId }),
  };
}

/**
 * Returns the task view without a status change. Used by the daemon CLI
 * gateway, which owns the start transition for a placed role.
 */
export async function getTaskReadView(
  ctx: Pick<QueryCtx, 'db'>,
  args: ReadTaskArgs
): Promise<ReadTaskResult> {
  const task = await loadReadableTask(ctx, args);
  return buildReadTaskResult(ctx, task, task.status, args.backlogChatroomId);
}

/**
 * Reads a task for a custom role and transitions an acknowledged or pending
 * task to in_progress.
 *
 * Idempotency: an already in_progress task is accepted unchanged.
 * A role with a placement is daemon-owned: this usecase retires its status
 * transition and returns the current view only.
 *
 * @throws Error if the task is not found, in another chatroom, assigned to
 *   another role, or in a terminal status
 */
export async function readTask(ctx: MutationCtx, args: ReadTaskArgs): Promise<ReadTaskResult> {
  const task = await loadReadableTask(ctx, args);
  if (task.status === 'in_progress') {
    return buildReadTaskResult(ctx, task, task.status, args.backlogChatroomId);
  }
  const placement = await resolveRolePlacement(ctx, {
    chatroomId: args.chatroomId,
    role: args.role,
  });
  if (placement !== null) {
    // The daemon owns the start transition for a placed role.
    return buildReadTaskResult(ctx, task, task.status, args.backlogChatroomId);
  }
  await transitionTask(ctx, task.taskId, 'in_progress', 'readTask');
  return buildReadTaskResult(ctx, task, 'in_progress', args.backlogChatroomId);
}
// ============================================================================
// HELPERS
// ============================================================================

async function buildReadTaskResult(
  ctx: Pick<QueryCtx, 'db'>,
  task: ReadableTask,
  status: ReadableTaskStatus,
  backlogChatroomId?: Id<'chatroom_rooms'> | null
): Promise<ReadTaskResult> {
  const attachments = await fetchTaskSourceAttachments(ctx, task, {
    includeMessageSessions: true,
    backlogChatroomId,
  });
  return {
    taskId: task.taskId,
    content: normalizeMarkdownContent(task.content),
    status,
    ...attachments,
  };
}
