import type { Doc } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { WorkspaceTaskInboxEventType } from '../../entities/chatroom-workspace-task-inbox';
import { removeActiveTaskHeader, syncActiveTaskHeader } from '../task/active-task-header';

/**
 * Syncs the `chatroom_activeTaskHeaders` projection that `listActive` reads.
 * Every task header change calls this function, so it is the single projection
 * sync point.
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
