/**
 * Ephemeral chatroom eligibility.
 *
 * The palette command and the create mutation ask the same question, so the
 * five conditions live here once: the parent is an owned main chatroom, its
 * primary workspace exists, a fresh fleet host advertises that workspace's
 * machine, and that machine reports Docker as available.
 *
 * An absent Docker value is `docker-unknown`, not unavailable: the flow must
 * not start work it cannot finish, but the copy wording stays honest.
 */

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { isMainChatroom } from '../../entities/chatroom';
import { FLEET_HOST_PRESENCE_WINDOW_MS } from '../../entities/ephemeral-start';
import { getPrimaryWorkspaceForChatroom } from '../workspace/get-primary-workspace-for-chatroom';

type DbCtx = QueryCtx | MutationCtx;

/** Why the palette command is unavailable. */
export type EphemeralEligibilityReason =
  | 'not-main'
  | 'workspace-missing'
  | 'host-offline'
  | 'host-unbound'
  | 'docker-unknown'
  | 'docker-unavailable';

export interface EphemeralEligibility {
  eligible: boolean;
  reason?: EphemeralEligibilityReason;
  parentChatroomId: Id<'chatroom_rooms'>;
  /** The fleet host that must run the copy and the create. */
  targetHostId?: string;
  /** The parent workspace machine the copy reads from. */
  sourceMachineId?: string;
  /** The parent workspace directory the copy reads from. */
  sourceWorkingDir?: string;
}

/** How many fresh presence rows one eligibility read inspects. */
const PRESENCE_SCAN_LIMIT = 50;

function reasonFor(
  parentChatroomId: Id<'chatroom_rooms'>,
  reason: EphemeralEligibilityReason
): EphemeralEligibility {
  return { eligible: false, reason, parentChatroomId };
}

/** The one eligibility rule. Callers must have authenticated the user first. */
// fallow-ignore-next-line complexity
export async function getEphemeralEligibility(
  ctx: DbCtx,
  input: {
    userId: Id<'users'>;
    parentChatroomId: Id<'chatroom_rooms'>;
    now: number;
  }
): Promise<EphemeralEligibility> {
  const parent = await ctx.db.get('chatroom_rooms', input.parentChatroomId);
  // A missing or foreign parent is not an eligible parent. The create path
  // rejects each with its own error before it calls this rule.
  if (parent === null || parent.ownerId !== input.userId) {
    return reasonFor(input.parentChatroomId, 'not-main');
  }
  if (!isMainChatroom(parent)) {
    return reasonFor(input.parentChatroomId, 'not-main');
  }

  const workspace = await getPrimaryWorkspaceForChatroom(ctx, parent._id);
  if (workspace === null) {
    return reasonFor(input.parentChatroomId, 'workspace-missing');
  }

  const freshHosts = await ctx.db
    .query('chatroom_fleetHosts')
    .withIndex('by_lastSeenAt', (q) =>
      q.gt('lastSeenAt', input.now - FLEET_HOST_PRESENCE_WINDOW_MS)
    )
    .order('desc')
    .take(PRESENCE_SCAN_LIMIT);
  const ownedHosts = freshHosts.filter((host) => host.userId === input.userId);
  if (ownedHosts.length === 0) {
    return reasonFor(input.parentChatroomId, 'host-offline');
  }
  const target = ownedHosts.find((host) => host.servedMachineId === workspace.machineId);
  if (target === undefined) {
    return reasonFor(input.parentChatroomId, 'host-unbound');
  }

  const capabilities = await ctx.db
    .query('chatroom_machineCapabilities')
    .withIndex('by_machineId', (q) => q.eq('machineId', workspace.machineId))
    .first();
  const dockerAvailable = capabilities?.dockerAvailable;
  if (dockerAvailable === undefined) {
    return reasonFor(input.parentChatroomId, 'docker-unknown');
  }
  if (!dockerAvailable) {
    return reasonFor(input.parentChatroomId, 'docker-unavailable');
  }

  return {
    eligible: true,
    parentChatroomId: parent._id,
    targetHostId: target.fleetHostId,
    sourceMachineId: workspace.machineId,
    sourceWorkingDir: workspace.workingDir,
  };
}

/** The setup row for one ephemeral chatroom, if it exists. */
export async function getEphemeralSetup(
  ctx: DbCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<Doc<'chatroom_ephemeralSetups'> | null> {
  return await ctx.db
    .query('chatroom_ephemeralSetups')
    .withIndex('by_chatroomId', (q) => q.eq('chatroomId', chatroomId))
    .first();
}
