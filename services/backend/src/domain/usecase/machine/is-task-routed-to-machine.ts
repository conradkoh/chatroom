import type { Id } from '../../../../convex/_generated/dataModel';
import type { QueryCtx } from '../../../../convex/_generated/server';
import { getRolePlacement } from '../agent/get-role-placement';

/** Confirms this machine currently hosts the task's assigned role placement. */
export async function isTaskRoutedToMachine(
  ctx: QueryCtx,
  task: { chatroomId: Id<'chatroom_rooms'>; assignedTo?: string },
  machineId: string
): Promise<boolean> {
  const role = task.assignedTo?.trim().toLowerCase();
  if (!role) return false;
  const placement = await getRolePlacement(ctx, { chatroomId: task.chatroomId, role });
  return placement?.machineId === machineId;
}
