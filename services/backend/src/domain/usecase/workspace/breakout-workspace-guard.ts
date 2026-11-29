/**
 * Workspace guards for breakout rooms.
 *
 * A breakout room owns exactly one workspace: the clone its container runs in. That working
 * dir must never be registered or selected by another chatroom, or the parent's daemon would
 * treat the room's clone as a main workspace and run host processes inside it.
 *
 * Used by the Convex workspace mutations only. The breakout runtime inserts its own workspace
 * row directly (P3), so it never passes these guards.
 */

import { ConvexError } from 'convex/values';

import { BACKEND_ERROR_CODES, type BackendError } from '../../../../config/errorCodes';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { normalizeWorkingDir } from '../../../../convex/workspacePathSecurity';
import { isBreakoutWorkspace } from '../../entities/breakout-room';

const RESERVED_MESSAGE =
  'This working directory belongs to a breakout room and cannot be used by another chatroom.';

function reservedError(): ConvexError<BackendError> {
  return new ConvexError<BackendError>({
    code: BACKEND_ERROR_CODES.BREAKOUT_WORKSPACE_RESERVED,
    message: RESERVED_MESSAGE,
  });
}

/**
 * Throws `BREAKOUT_WORKSPACE_RESERVED` when a breakout workspace on the machine already owns
 * `workingDir`, whether or not that row was soft-removed: the clone still exists on disk.
 *
 * An unparseable dir returns without throwing so the caller keeps its own
 * `INVALID_WORKING_DIR` behaviour.
 */
export async function assertWorkingDirNotReservedByBreakout(
  ctx: QueryCtx | MutationCtx,
  input: { chatroomId: Id<'chatroom_rooms'>; machineId: string; workingDir: string }
): Promise<void> {
  let workingDir: string;
  try {
    workingDir = normalizeWorkingDir(input.workingDir);
  } catch {
    return;
  }

  const rows = await ctx.db
    .query('chatroom_workspaces')
    .withIndex('by_machine_workingDir', (q) =>
      q.eq('machineId', input.machineId).eq('workingDir', workingDir)
    )
    .collect();

  if (rows.some((row) => isBreakoutWorkspace(row) && row.chatroomId !== input.chatroomId)) {
    throw reservedError();
  }
}

/** Throws when `workspace` is another chatroom's breakout workspace. */
export function assertBreakoutWorkspaceBelongsToChatroom(
  workspace: { chatroomId: Id<'chatroom_rooms'>; scope?: 'breakout' | undefined },
  chatroomId: Id<'chatroom_rooms'>
): void {
  if (isBreakoutWorkspace(workspace) && workspace.chatroomId !== chatroomId) {
    throw reservedError();
  }
}
