import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { omitUndefined } from '../../../../convex/lib/omitUndefined';
import {
  WorkspaceTaskInboxEventType,
  type WorkspaceTaskInboxTaskHeader,
} from '../../entities/chatroom-workspace-task-inbox';
import { removeActiveTaskHeader, syncActiveTaskHeader } from '../task/active-task-header';

/**
 * Builds the slim task header served by the legacy `listPending` view.
 * It keeps only the header keys, so content stays on `chatroom_tasks`.
 */
export function toWorkspaceTaskInboxTaskHeader(task: {
  taskId: Id<'chatroom_tasks'>;
  chatroomId: Id<'chatroom_rooms'>;
  status: string;
  assignedTo?: string;
  createdAt: number;
  updatedAt: number;
  startInNewSession?: boolean;
}): WorkspaceTaskInboxTaskHeader {
  return omitUndefined({
    taskId: task.taskId,
    chatroomId: task.chatroomId,
    status: task.status,
    assignedTo: task.assignedTo,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    startInNewSession: task.startInNewSession,
  });
}

/**
 * Syncs the `chatroom_activeTaskHeaders` projection that `listActive` reads.
 * Every task header change calls this function, so it is the single projection
 * sync point. P5 stops writing the legacy `chatroomWorkspaceTaskInbox` events.
 */
export async function writeWorkspaceTaskInboxEvent(
  ctx: MutationCtx,
  eventType: WorkspaceTaskInboxEventType,
  task: Doc<'chatroom_tasks'>
): Promise<void> {
  if (eventType === WorkspaceTaskInboxEventType.TaskDeleted) {
    await removeActiveTaskHeader(ctx, task._id);
    return;
  }
  await syncActiveTaskHeader(ctx, task);
}
