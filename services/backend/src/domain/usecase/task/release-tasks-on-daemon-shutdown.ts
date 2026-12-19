/**
 * Releases every non-pending task the machine's roles hold back to `pending`.
 *
 * Called on daemon shutdown: the daemon knows for certain that no agent on the
 * machine is processing anything once it exits, so every `acknowledged` /
 * `in_progress` task assigned to a machine-owned role is handed back for
 * reprocessing on the next daemon boot.
 *
 * The backend still stores task status, so the release runs as a backend
 * mutation scoped to the machine's routing targets (placements, with the
 * legacy launch-request fallback for unconverted chatrooms) — broader than the
 * daemon's local read model, which may have lost track of roles.
 */

import { transitionInFlightTasksToPending } from './release-tasks-on-agent-exit';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { authorizeRoomOwnerMachine } from '../agent/room-owner-machine';
import { listMachineRoleTargets } from '../machine/list-assigned-task-status-for-machine';

export async function releaseTasksOnDaemonShutdown(
  ctx: MutationCtx,
  args: { machineId: string; actorUserId: Id<'users'> }
): Promise<number> {
  const targets = await listMachineRoleTargets(ctx, { machineId: args.machineId });
  // Verify each distinct room once; only the owner's authorized rooms release
  // tasks. An unauthorized/absent room is skipped entirely.
  const authorized = new Map<Id<'chatroom_rooms'>, boolean>();
  let released = 0;
  for (const target of targets) {
    if (!authorized.has(target.chatroomId)) {
      authorized.set(
        target.chatroomId,
        (await authorizeRoomOwnerMachine(ctx, {
          actorUserId: args.actorUserId,
          machineId: args.machineId,
          chatroomId: target.chatroomId,
        })) !== null
      );
    }
    if (!authorized.get(target.chatroomId)) continue;
    released += await transitionInFlightTasksToPending(ctx, {
      chatroomId: target.chatroomId,
      trigger: 'releaseTasksOnDaemonShutdown',
      assignedTo: target.role,
    });
  }
  return released;
}
