/**
 * Register the host copy of an ephemeral chatroom as the child's primary workspace.
 *
 * The fleet host serves the parent's source machine. The host copies the parent
 * directory into a per-chatroom folder, and the source machine's daemon runs the
 * child's agents in that folder. The ephemeral container mounts the same folder
 * at `/workspace`. The copy path is a host path, so the host reports it; the
 * backend cannot derive it.
 *
 * A child that already has a primary workspace keeps it. The report is
 * idempotent, so a retried copy never creates a second workspace.
 */

import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { normalizeWorkingDir } from '../../../../convex/workspacePathSecurity';
import { insertInitialPrimaryWorkspace } from '../workspace/insert-initial-primary-workspace';
import { registerWorkspace } from '../workspace/register-workspace';

export interface RegisterEphemeralWorkspaceInput {
  chatroomId: Id<'chatroom_rooms'>;
  /** The parent workspace machine; the fleet host serves it. */
  sourceMachineId: string;
  /** The absolute host path of the copied directory. */
  workingDir: string;
}

/**
 * Create the workspace row and its primary selection. Returns the selected
 * workspace id, or `null` when the source machine row is gone.
 */
export async function registerEphemeralWorkspace(
  ctx: MutationCtx,
  input: RegisterEphemeralWorkspaceInput
): Promise<Id<'chatroom_workspaces'> | null> {
  const workingDir = normalizeWorkingDir(input.workingDir);

  const machine = await ctx.db
    .query('chatroom_machines')
    .withIndex('by_machineId', (q) => q.eq('machineId', input.sourceMachineId))
    .first();
  if (machine === null) return null;

  const primary = await ctx.db
    .query('chatroom_primaryWorkspaces')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', input.chatroomId))
    .first();
  if (primary !== null) return primary.workspaceId;

  const workspaceId = await registerWorkspace(ctx, {
    chatroomId: input.chatroomId,
    machineId: input.sourceMachineId,
    workingDir,
    hostname: machine.hostname,
    registeredBy: 'host',
  });
  await insertInitialPrimaryWorkspace(ctx, { chatroomId: input.chatroomId, workspaceId });
  return workspaceId;
}
