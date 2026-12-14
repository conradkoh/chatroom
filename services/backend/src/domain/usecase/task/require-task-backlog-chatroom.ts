import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { QueryCtx } from '../../../../convex/_generated/server';
import { requireAvailableBacklogChatroom } from '../backlog/resolve-backlog-chatroom';

type TaskReference = Pick<Doc<'chatroom_tasks'>, 'chatroomId' | 'sourceMessageId'>;

/** Authorize a task's backlog owner only when one of its source messages uses backlog references. */
export async function requireTaskBacklogChatroom(
  ctx: QueryCtx,
  sessionId: string,
  chatroomId: Id<'chatroom_rooms'>,
  tasks: readonly TaskReference[]
): Promise<Id<'chatroom_rooms'> | null | undefined> {
  const sourceMessageIds = tasks
    .filter((task) => task.chatroomId === chatroomId)
    .map((task) => task.sourceMessageId)
    .filter((messageId): messageId is Id<'chatroom_messages'> => messageId !== undefined);
  const sourceMessages = await Promise.all(
    sourceMessageIds.map((messageId) => ctx.db.get('chatroom_messages', messageId))
  );
  if (
    !sourceMessages.some(
      (message) =>
        message?.chatroomId === chatroomId && Boolean(message.attachedBacklogItemIds?.length)
    )
  ) {
    return undefined;
  }
  return (await requireAvailableBacklogChatroom(ctx, sessionId, chatroomId)).chatroomId;
}
