/**
 * Ephemeral chatroom eligibility.
 *
 * The palette command and the create mutation ask the same question, so the
 * four conditions live here once: the parent is an owned main chatroom, its
 * primary workspace exists, a fresh workspace host advertises that workspace's
 * machine, and the host can be named as the request target.
 *
 * An owned ephemeral chatroom id resolves to its stored main parent through
 * `resolveMainParentChatroom`, so the palette read, the dialog read, the upload
 * target and the create call agree on one main parent id.
 *
 * Setup is host-only: no Docker capability is read or required.
 */

import { resolveMainParentChatroom } from './resolve-main-parent-chatroom';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { listFreshOwnedHosts } from '../ephemeral-start/presence';
import { getPrimaryWorkspaceForChatroom } from '../workspace/get-primary-workspace-for-chatroom';

type DbCtx = QueryCtx | MutationCtx;

/** Why the palette command is unavailable. */
export type EphemeralEligibilityReason =
  'not-main' | 'workspace-missing' | 'host-offline' | 'host-unbound';

export interface EphemeralEligibility {
  eligible: boolean;
  reason?: EphemeralEligibilityReason;
  parentChatroomId: Id<'chatroom_rooms'>;
  /** The workspace host that must run the copy. */
  targetHostId?: string;
  /** The parent workspace machine the copy reads from. */
  sourceMachineId?: string;
  /** The parent workspace directory the copy reads from. */
  sourceWorkingDir?: string;
}

// The bounded scan lives beside the presence rule; eligibility reuses it.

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
  // input.parentChatroomId is the addressed chatroom: an owned main chatroom,
  // or an owned ephemeral chatroom that resolves to its main parent.
  const lookup = await resolveMainParentChatroom(ctx, {
    userId: input.userId,
    chatroomId: input.parentChatroomId,
  });
  if (lookup.status !== 'resolved') return reasonFor(input.parentChatroomId, 'not-main');
  const parent = lookup.parent;

  const workspace = await getPrimaryWorkspaceForChatroom(ctx, parent._id);
  if (workspace === null) return reasonFor(parent._id, 'workspace-missing');

  const freshHosts = await listFreshOwnedHosts(ctx, { userId: input.userId, now: input.now });
  if (freshHosts.length === 0) return reasonFor(parent._id, 'host-offline');
  const target = freshHosts.find((host) => host.servedMachineId === workspace.machineId);
  if (target === undefined) return reasonFor(parent._id, 'host-unbound');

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
