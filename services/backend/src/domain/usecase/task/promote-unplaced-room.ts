/**
 * Automatic queue promotion for unplaced (custom) rooms.
 *
 * A role with a machine placement is daemon-owned: the daemon completes tasks
 * locally, projects the status, and requests promotion through
 * `promoteNextTaskForDaemon`. A room whose team entry point has no placement
 * has no daemon, so its backend triggers keep the guarded synchronous
 * promotion path.
 *
 * Every caller runs this helper at a trigger site. The helper does nothing for
 * a placed room and returns the shared `promoteNextTask` result for an
 * unplaced room.
 */

import { promoteNextTask, type PromoteNextTaskResult } from './promote-next-task';
import type { Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { withActiveTeamStructure } from '../../../../convex/lib/chatroomTeam';
import { makePromoteNextTaskDeps } from '../../../../convex/lib/promoteNextTaskDeps';
import { getTeamEntryPoint } from '../../entities/team';
import { resolveRolePlacement } from '../agent/get-role-placement';

export type AutoPromoteResult =
  PromoteNextTaskResult | { promoted: null; reason: 'daemon_owned' | 'skipped_not_entry_point' };

export async function autoPromoteUnplacedRoom(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>,
  options?: { entryPointRole?: string | undefined }
): Promise<AutoPromoteResult> {
  const raw = await ctx.db.get('chatroom_rooms', chatroomId);
  if (!raw) return { promoted: null, reason: 'daemon_owned' };
  const chatroom = await withActiveTeamStructure(ctx, raw);
  const entryPoint = getTeamEntryPoint(chatroom);
  if (!entryPoint) return { promoted: null, reason: 'daemon_owned' };
  if (
    options?.entryPointRole !== undefined &&
    entryPoint.toLowerCase() !== options.entryPointRole.trim().toLowerCase()
  ) {
    return { promoted: null, reason: 'skipped_not_entry_point' };
  }
  const placement = await resolveRolePlacement(ctx, { chatroomId, role: entryPoint });
  if (placement !== null) return { promoted: null, reason: 'daemon_owned' };
  return promoteNextTask(chatroomId, makePromoteNextTaskDeps(ctx));
}
