/**
 * fetch-task-source-attachments
 *
 * Shared helpers for fetching attachments linked through a task's source message.
 * Used by read-task (mutation) and listTasks (query) to enrich task results with
 * their source message's attached backlog items, snippets, tasks, and messages.
 */

import type { Doc, Id, TableNames } from '../../../../convex/_generated/dataModel';
import type { QueryCtx } from '../../../../convex/_generated/server';
import { normalizeMarkdownContent } from '../../entities/markdown-content';
import type { DeliveryAttachedMessage } from '../../entities/message-attachments';
import { resolveMessageSessionId } from '../conversation/resolve-session-window';

export type TaskSourceAttachments = {
  attachedTasks?: { _id: string; content: string; status: string }[] | undefined;
  attachedBacklogItems?: { id: string; content: string; status: string }[] | undefined;
  attachedMessages?: (DeliveryAttachedMessage & { _creationTime: number })[] | undefined;
  attachedSnippets?:
    { reference: string; fileSource: string; selectedContent: string }[] | undefined;
  attachedCodesketches?: { name: string; files: { path: string; content: string }[] }[] | undefined;
};

// fallow-ignore-next-line complexity
export async function fetchTaskSourceAttachments(
  ctx: Pick<QueryCtx, 'db'>,
  task: {
    chatroomId: Id<'chatroom_rooms'>;
    sourceMessageId?: Id<'chatroom_messages'> | undefined;
  },
  options?: {
    includeMessageSessions?: boolean | undefined;
    backlogChatroomId?: Id<'chatroom_rooms'> | null | undefined;
  }
): Promise<TaskSourceAttachments> {
  const [
    attachedBacklogItems,
    attachedSnippets,
    attachedTasks,
    attachedMessages,
    attachedCodesketches,
  ] = await Promise.all([
    fetchAttachedBacklogItems(ctx, task, options?.backlogChatroomId),
    fetchAttachedSnippets(ctx, task),
    fetchAttachedTasks(ctx, task),
    fetchAttachedMessages(ctx, task, options?.includeMessageSessions),
    fetchAttachedCodeSketches(ctx, task),
  ]);

  const result: TaskSourceAttachments = {};
  if (attachedBacklogItems.length > 0) result.attachedBacklogItems = attachedBacklogItems;
  if (attachedSnippets.length > 0) result.attachedSnippets = attachedSnippets;
  if (attachedTasks.length > 0) result.attachedTasks = attachedTasks;
  if (attachedMessages.length > 0) result.attachedMessages = attachedMessages;
  if (attachedCodesketches.length > 0) result.attachedCodesketches = attachedCodesketches;
  return result;
}

async function getSourceMessage(
  ctx: Pick<QueryCtx, 'db'>,
  task: {
    chatroomId: Id<'chatroom_rooms'>;
    sourceMessageId?: Id<'chatroom_messages'> | undefined;
  }
) {
  if (!task.sourceMessageId) return null;
  const sourceMessage = await ctx.db.get('chatroom_messages', task.sourceMessageId);
  return sourceMessage?.chatroomId === task.chatroomId ? sourceMessage : null;
}

// fallow-ignore-next-line complexity
async function fetchAttachedDocs<TableName extends TableNames, TResult>(
  ctx: Pick<QueryCtx, 'db'>,
  table: TableName,
  ids: Id<TableName>[] | undefined,
  mapDoc: (doc: Doc<TableName>) => TResult | null | Promise<TResult | null>
): Promise<TResult[]> {
  if (!ids?.length) return [];
  const items: TResult[] = [];
  for (const id of ids) {
    const doc = await ctx.db.get(table, id);
    if (doc) {
      const item = await mapDoc(doc);
      if (item !== null) items.push(item);
    }
  }
  return items;
}

async function fetchAttachedBacklogItems(
  ctx: Pick<QueryCtx, 'db'>,
  task: {
    chatroomId: Id<'chatroom_rooms'>;
    sourceMessageId?: Id<'chatroom_messages'> | undefined;
  },
  backlogChatroomId?: Id<'chatroom_rooms'> | null
): Promise<{ id: string; content: string; status: string }[]> {
  const sourceMessage = await getSourceMessage(ctx, task);
  if (!backlogChatroomId) return [];
  return fetchAttachedDocs(
    ctx,
    'chatroom_backlog',
    sourceMessage?.attachedBacklogItemIds,
    (item) =>
      item.chatroomId === backlogChatroomId
        ? {
            id: item._id,
            content: normalizeMarkdownContent(item.content),
            status: item.status,
          }
        : null
  );
}

async function fetchAttachedSnippets(
  ctx: Pick<QueryCtx, 'db'>,
  task: {
    chatroomId: Id<'chatroom_rooms'>;
    sourceMessageId?: Id<'chatroom_messages'> | undefined;
  }
): Promise<{ reference: string; fileSource: string; selectedContent: string }[]> {
  const sourceMessage = await getSourceMessage(ctx, task);
  return sourceMessage?.attachedSnippets ?? [];
}

async function fetchAttachedCodeSketches(
  ctx: Pick<QueryCtx, 'db'>,
  task: {
    chatroomId: Id<'chatroom_rooms'>;
    sourceMessageId?: Id<'chatroom_messages'> | undefined;
  }
): Promise<{ name: string; files: { path: string; content: string }[] }[]> {
  const sourceMessage = await getSourceMessage(ctx, task);
  return sourceMessage?.attachedCodesketches ?? [];
}

async function fetchAttachedTasks(
  ctx: Pick<QueryCtx, 'db'>,
  task: {
    chatroomId: Id<'chatroom_rooms'>;
    sourceMessageId?: Id<'chatroom_messages'> | undefined;
  }
): Promise<{ _id: string; content: string; status: string }[]> {
  const sourceMessage = await getSourceMessage(ctx, task);
  return fetchAttachedDocs(ctx, 'chatroom_tasks', sourceMessage?.attachedTaskIds, (attached) =>
    attached.chatroomId === task.chatroomId
      ? {
          _id: attached._id,
          content: normalizeMarkdownContent(attached.content),
          status: attached.status,
        }
      : null
  );
}

async function fetchAttachedMessages(
  ctx: Pick<QueryCtx, 'db'>,
  task: {
    chatroomId: Id<'chatroom_rooms'>;
    sourceMessageId?: Id<'chatroom_messages'> | undefined;
  },
  includeMessageSessions?: boolean
): Promise<NonNullable<TaskSourceAttachments['attachedMessages']>> {
  const sourceMessage = await getSourceMessage(ctx, task);
  if (!sourceMessage?.attachedMessageIds?.length) return [];

  return fetchAttachedDocs(
    ctx,
    'chatroom_messages',
    sourceMessage.attachedMessageIds,
    async (attached) => {
      if (attached.chatroomId !== task.chatroomId) return null;
      return {
        _id: attached._id,
        content: attached.content,
        senderRole: attached.senderRole,
        _creationTime: attached._creationTime,
        ...(includeMessageSessions
          ? { sessionId: await resolveMessageSessionId(ctx, attached) }
          : {}),
      };
    }
  );
}
