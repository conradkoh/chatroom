import { autoPromoteUnplacedRoom } from './promote-unplaced-room';
import {
  resolveMessageForTask,
  resolveUserMessageRef,
  type ResolvedUserMessageRef,
} from './resolve-user-message-task-link';
import { adjustTaskCount, statusToCountField } from './task-counts';
import { writeMachineTaskChange } from './write-machine-task-change';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { WorkspaceTaskInboxEventType } from '../../entities/chatroom-workspace-task-inbox';
import { ACTIVE_TASK_STATUSES } from '../../entities/task';
import { resolvePendingHandoffIfQueueEmpty } from '../chatroom/unread-status';
import { writeWorkspaceTaskInboxEvent } from '../machine/write-workspace-task-inbox-event';
import { deleteMessageReadModel } from '../message/message-read-model';

export type DeleteUserMessageOrTaskArgs =
  | { type: 'task'; taskId: Id<'chatroom_tasks'> }
  | {
      type: 'message';
      messageId: Id<'chatroom_messages'> | Id<'chatroom_messageQueue'>;
    };

export async function deleteUserMessageOrTask(
  ctx: MutationCtx,
  args: DeleteUserMessageOrTaskArgs
): Promise<{ success: true }> {
  const chatroomId =
    args.type === 'task'
      ? await deleteByTaskId(ctx, args.taskId)
      : await deleteByMessageId(ctx, args.messageId);
  if (chatroomId !== null) {
    await resolvePendingHandoffIfQueueEmpty(ctx, chatroomId);
  }
  return { success: true };
}

async function deleteByTaskId(
  ctx: MutationCtx,
  taskId: Id<'chatroom_tasks'>
): Promise<Id<'chatroom_rooms'> | null> {
  const task = await ctx.db.get('chatroom_tasks', taskId);
  if (!task) {
    return null;
  }

  await deleteTaskAndLinkedMessages(ctx, task);
  return task.chatroomId;
}

async function deleteByMessageId(
  ctx: MutationCtx,
  messageId: Id<'chatroom_messages'> | Id<'chatroom_messageQueue'>
): Promise<Id<'chatroom_rooms'> | null> {
  const resolved = await resolveUserMessageRef(ctx, messageId);
  if (!resolved) {
    return null;
  }

  if (resolved.kind === 'queued') {
    await deleteQueuedUserMessage(ctx, resolved);
  } else {
    await deleteMaterializedUserMessage(ctx, resolved);
  }
  return resolved.record.chatroomId;
}

async function deleteQueuedUserMessage(
  ctx: MutationCtx,
  resolved: Extract<ResolvedUserMessageRef, { kind: 'queued' }>
): Promise<void> {
  await ctx.db.delete('chatroom_messageQueue', resolved.record._id);
  await adjustTaskCount(ctx, resolved.record.chatroomId, 'queueSize', -1);
}

async function deleteMaterializedUserMessage(
  ctx: MutationCtx,
  resolved: Extract<ResolvedUserMessageRef, { kind: 'materialized' }>
): Promise<void> {
  const message = resolved.record;
  if (!message.taskId) {
    await deleteMessageReadModel(ctx, message._id);
    await ctx.db.delete('chatroom_messages', message._id);
    return;
  }

  const task = await ctx.db.get('chatroom_tasks', message.taskId);
  if (task) {
    await deleteTaskAndLinkedMessages(ctx, task);
    return;
  }

  await deleteMessageReadModel(ctx, message._id);
  await ctx.db.delete('chatroom_messages', message._id);
}

async function deleteTaskAndLinkedMessages(
  ctx: MutationCtx,
  task: Doc<'chatroom_tasks'>
): Promise<void> {
  await writeWorkspaceTaskInboxEvent(ctx, WorkspaceTaskInboxEventType.TaskDeleted, task);
  await writeMachineTaskChange(ctx, {
    previous: task,
    next: null,
    origin: 'ingress',
  });
  await decrementTaskStatusCount(ctx, task);
  await deleteMessagesForTask(ctx, task);
  await ctx.db.delete('chatroom_tasks', task._id);
  // Deleting an active task can leave the room with no active task. An
  // unplaced (custom) room promotes its queue through the guarded helper; a
  // placed room returns `daemon_owned` and its daemon requests promotion after
  // it applies the delete task change.
  if (ACTIVE_TASK_STATUSES.has(task.status)) {
    await autoPromoteUnplacedRoom(ctx, task.chatroomId);
  }
}

async function decrementTaskStatusCount(
  ctx: MutationCtx,
  task: Doc<'chatroom_tasks'>
): Promise<void> {
  const countField = statusToCountField(task.status);
  if (!countField) {
    return;
  }
  await adjustTaskCount(ctx, task.chatroomId, countField, -1);
}

async function deleteMessagesForTask(ctx: MutationCtx, task: Doc<'chatroom_tasks'>): Promise<void> {
  const messageIds = await collectMessageIdsForTask(ctx, task);
  for (const messageId of messageIds) {
    await deleteMessageReadModel(ctx, messageId);
    await ctx.db.delete('chatroom_messages', messageId);
  }
}

async function collectMessageIdsForTask(
  ctx: MutationCtx,
  task: Doc<'chatroom_tasks'>
): Promise<Set<Id<'chatroom_messages'>>> {
  const linkedMessages = await ctx.db
    .query('chatroom_messages')
    .withIndex('by_taskId', (q) => q.eq('taskId', task._id))
    .collect();

  const messageIds = new Set(linkedMessages.map((m) => m._id));
  const sourceMessage = await resolveMessageForTask(ctx, task);
  if (sourceMessage) {
    messageIds.add(sourceMessage._id);
  }
  return messageIds;
}
