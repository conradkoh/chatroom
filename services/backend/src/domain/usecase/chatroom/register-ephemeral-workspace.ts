/**
 * Register the host copy of an ephemeral chatroom as the child's primary workspace.
 *
 * The fleet host serves the parent's source machine. The host copies the parent
 * directory into a per-chatroom copy root. For a nested Git workspace, the
 * source machine's daemon runs the child's agents in the selected directory
 * under that root. The ephemeral container mounts the copy root at `/workspace`,
 * and cleanup removes the copy root. The selected path is a host path, so the
 * host reports it; the backend cannot derive it.
 *
 * A child that already has a primary workspace keeps it. The report is
 * idempotent, so a retried copy never creates a second workspace.
 *
 * A failed registration never fails the caller. The copy is a host fact, and a
 * rolled-back copy fact leaves the child in `starting` with no retry. This use
 * case logs one warning and returns instead.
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
  /** The absolute host path of the selected directory inside the copy. */
  workingDir: string;
}

/** Create the workspace row and its primary selection, or log why it is absent. */
export async function registerEphemeralWorkspace(
  ctx: MutationCtx,
  input: RegisterEphemeralWorkspaceInput
): Promise<void> {
  try {
    await register(ctx, input);
  } catch (error) {
    console.warn(
      `[registerEphemeralWorkspace] Could not register the copied workspace for chatroom ${input.chatroomId}:`,
      error
    );
  }
}

async function register(ctx: MutationCtx, input: RegisterEphemeralWorkspaceInput): Promise<void> {
  const workingDir = normalizeWorkingDir(input.workingDir);

  const machine = await ctx.db
    .query('chatroom_machines')
    .withIndex('by_machineId', (q) => q.eq('machineId', input.sourceMachineId))
    .first();
  if (machine === null) {
    console.warn(
      `[registerEphemeralWorkspace] Source machine ${input.sourceMachineId} is missing, so chatroom ${input.chatroomId} has no copied workspace.`
    );
    return;
  }

  const primary = await ctx.db
    .query('chatroom_primaryWorkspaces')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', input.chatroomId))
    .first();
  if (primary !== null) return;

  const workspaceId = await registerWorkspace(ctx, {
    chatroomId: input.chatroomId,
    machineId: input.sourceMachineId,
    workingDir,
    hostname: machine.hostname,
    registeredBy: 'host',
  });
  await insertInitialPrimaryWorkspace(ctx, { chatroomId: input.chatroomId, workspaceId });
}
