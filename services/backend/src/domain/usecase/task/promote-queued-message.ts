import { createTask } from './create-task';
import { adjustTaskCount } from './task-counts';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { withActiveTeamStructure } from '../../../../convex/lib/chatroomTeam';
import { getAndIncrementQueuePosition } from '../../../../convex/lib/chatroomUtils';
import { normalizePersistedTaskEnvelope } from '../../../../convex/lib/taskEnvelope';
import { getTeamEntryPoint } from '../../entities/team';
import { insertChatroomMessage, linkMessageToTask } from '../message/message-read-model';

/**
 * Promotes a staged message from chatroom_messageQueue to chatroom_messages,
 * and creates a new task (with status 'pending') for the message.
 *
 * This is the single promotion point:
 * - Inserts new chatroom_messages record from queue data
 * - Creates a new chatroom_tasks record with status 'pending'
 * - Sets task.sourceMessageId to the new message
 * - Deletes the chatroom_messageQueue record
 *
 * This is idempotent by queuedMessageId: if the queue record no longer exists,
 * it returns null without side effects.
 *
 * @returns { messageId, taskId } if promoted, null if queue record not found.
 */
export async function promoteQueuedMessage(
  ctx: MutationCtx,
  queuedMessageId: Id<'chatroom_messageQueue'>
): Promise<{ messageId: Id<'chatroom_messages'>; taskId: Id<'chatroom_tasks'> } | null> {
  const queueRecord = await ctx.db.get('chatroom_messageQueue', queuedMessageId);
  if (!queueRecord) return null;

  const rawChatroom = await ctx.db.get('chatroom_rooms', queueRecord.chatroomId);
  if (!rawChatroom) return null;
  const chatroom = await withActiveTeamStructure(ctx, rawChatroom);
  const queuePosition = await getAndIncrementQueuePosition(ctx, chatroom);

  // The canonical envelope is the atomic policy snapshot copied from the queue
  // row to the promoted task. Legacy rows (no taskEnvelope stored) are
  // normalized once from their scalar policy fields into a complete envelope.
  const taskEnvelope = normalizePersistedTaskEnvelope(queueRecord);

  // Copy from staging → messages
  const messageId = await insertChatroomMessage(ctx, {
    chatroomId: queueRecord.chatroomId,
    senderRole: queueRecord.senderRole,
    ...(queueRecord.targetRole !== undefined ? { targetRole: queueRecord.targetRole } : {}),
    content: queueRecord.content,
    type: queueRecord.type,
    // New Session marker projection from the normalized envelope. Absent means continue.
    ...(taskEnvelope.sessionPolicy === 'new' ? { startInNewSession: true } : {}),
    ...(queueRecord.attachedTaskIds?.length && { attachedTaskIds: queueRecord.attachedTaskIds }),
    ...(queueRecord.attachedBacklogItemIds?.length && {
      attachedBacklogItemIds: queueRecord.attachedBacklogItemIds,
    }),
    ...(queueRecord.attachedArtifactIds?.length && {
      attachedArtifactIds: queueRecord.attachedArtifactIds,
    }),
    ...(queueRecord.attachedMessageIds?.length && {
      attachedMessageIds: queueRecord.attachedMessageIds,
    }),
    ...(queueRecord.attachedSnippets?.length && {
      attachedSnippets: queueRecord.attachedSnippets,
    }),
    ...(queueRecord.attachedCodesketches?.length && {
      attachedCodesketches: queueRecord.attachedCodesketches,
    }),
    // DEPRECATED: pass through legacy workflow attachments if present on queued rows.
    ...(queueRecord.attachedWorkflowIds?.length && {
      attachedWorkflowIds: queueRecord.attachedWorkflowIds,
    }),
    ...(queueRecord.sourcePlatform ? { sourcePlatform: queueRecord.sourcePlatform } : {}),
    ...(queueRecord.scheduledPromptId ? { scheduledPromptId: queueRecord.scheduledPromptId } : {}),
  });

  // Note: acknowledgedAt is intentionally NOT set here.
  // Context-building queries filter out user messages where acknowledgedAt is undefined,
  // so the promoted message will only appear in agent context once the agent claims it
  // (via claimTask → sets acknowledgedAt on the message).
  // This is the correct behavior — the message should not count as context until it is being worked on.

  // Create task for the promoted message (task is created here, not at queue time)
  const { taskId } = await createTask(ctx, {
    chatroomId: queueRecord.chatroomId,
    createdBy: 'user',
    content: queueRecord.content,
    forceStatus: 'pending',
    assignedTo: getTeamEntryPoint(chatroom) ?? undefined,
    sourceMessageId: messageId,
    queuePosition,
    startInNewSession: queueRecord.startInNewSession,
    ...(queueRecord.attachedTaskIds?.length && { attachedTaskIds: queueRecord.attachedTaskIds }),
    // TEMPORARY legacy scalar projections for existing readers; derived from the
    // queue row and NOT independent policy inputs. Remove after reader migration.
    conversationMode: taskEnvelope.conversationMode,
    taskEnvelope,
  });

  // Patch message with taskId (bidirectional link)
  await linkMessageToTask(ctx, messageId, taskId);

  // Delete the queue record (no longer needed after promotion)
  await ctx.db.delete('chatroom_messageQueue', queuedMessageId);

  // Decrement the queue size counter
  await adjustTaskCount(ctx, queueRecord.chatroomId, 'queueSize', -1);

  return { messageId, taskId };
}
