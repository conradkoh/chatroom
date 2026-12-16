/**
 * Register the host copy of an ephemeral chatroom as the child's primary workspace.
 *
 * The workspace host serves the parent's source machine. The host copies the
 * parent directory into a per-chatroom copy root. For a nested Git workspace,
 * the source machine's daemon runs the child's agents in the selected directory
 * under that root. Cleanup removes the copy root. The selected path is a host
 * path, so the host reports it; the backend cannot derive it.
 *
 * A child that already has a primary workspace on the same machine and path
 * keeps it. The report is idempotent, so a retried copy never creates a second
 * workspace. A primary that points at another machine or path is replaced, so
 * `ready` always names the current copied workspace.
 *
 * Registration returns a result so the host can fail honestly with
 * `workspace-register-failed`. The copy fact stays stored either way.
 */

import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { normalizeWorkingDir } from '../../../../convex/workspacePathSecurity';
import { deleteChatroomWorkspaceRows } from '../workspace/delete-chatroom-workspace-rows';
import { insertInitialPrimaryWorkspace } from '../workspace/insert-initial-primary-workspace';
import { registerWorkspace } from '../workspace/register-workspace';

export interface RegisterEphemeralWorkspaceInput {
  chatroomId: Id<'chatroom_rooms'>;
  /** The parent workspace machine; the workspace host serves it. */
  sourceMachineId: string;
  /** The absolute host path of the selected directory inside the copy. */
  workingDir: string;
}

export type RegisterEphemeralWorkspaceFailureReason = 'source-missing' | 'invalid-path';

export type RegisterEphemeralWorkspaceResult =
  { registered: true } | { registered: false; reason: RegisterEphemeralWorkspaceFailureReason };

/** Create the workspace row and its primary selection, or return why it is absent. */
export async function registerEphemeralWorkspace(
  ctx: MutationCtx,
  input: RegisterEphemeralWorkspaceInput
): Promise<RegisterEphemeralWorkspaceResult> {
  let workingDir: string;
  try {
    workingDir = normalizeWorkingDir(input.workingDir);
  } catch (error) {
    console.warn(
      `[registerEphemeralWorkspace] Could not register the copied workspace for chatroom ${input.chatroomId}:`,
      error
    );
    return { registered: false, reason: 'invalid-path' };
  }

  const machine = await ctx.db
    .query('chatroom_machines')
    .withIndex('by_machineId', (q) => q.eq('machineId', input.sourceMachineId))
    .first();
  if (machine === null) {
    console.warn(
      `[registerEphemeralWorkspace] Source machine ${input.sourceMachineId} is missing, so chatroom ${input.chatroomId} has no copied workspace.`
    );
    return { registered: false, reason: 'source-missing' };
  }

  const primary = await ctx.db
    .query('chatroom_primaryWorkspaces')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', input.chatroomId))
    .first();
  if (primary !== null) {
    const current = await ctx.db.get('chatroom_workspaces', primary.workspaceId);
    const matches =
      current !== null &&
      current.removedAt === undefined &&
      current.machineId === input.sourceMachineId &&
      current.workingDir === workingDir;
    if (matches) return { registered: true };
    await deleteChatroomWorkspaceRows(ctx, input.chatroomId);
  }

  const workspaceId = await registerWorkspace(ctx, {
    chatroomId: input.chatroomId,
    machineId: input.sourceMachineId,
    workingDir,
    hostname: machine.hostname,
    registeredBy: 'host',
  });
  await insertInitialPrimaryWorkspace(ctx, { chatroomId: input.chatroomId, workspaceId });
  return { registered: true };
}
