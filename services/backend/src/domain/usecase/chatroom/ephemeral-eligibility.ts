/**
 * Ephemeral chatroom eligibility.
 *
 * The palette command and the create mutation ask the same question, so the
 * four conditions live here once: the parent is an owned main chatroom, its
 * primary workspace exists, a fresh workspace host advertises that workspace's
 * machine, and the host can be named as the request target.
 *
 * An owned ephemeral chatroom id resolves to its stored main parent here, so
 * the palette read, the dialog read, the upload target and the create call
 * agree on one main parent id.
 *
 * Setup is host-only: no Docker capability is read or required.
 */

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { isMainChatroom } from '../../entities/chatroom';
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

/** Status a caller reads after resolving an addressed chatroom id to its parent. */
export type MainParentLookup =
  | { status: 'resolved'; parent: Doc<'chatroom_rooms'> }
  | { status: 'missing' } // the addressed row or the stored parent row does not exist
  | { status: 'not-owned' } // the addressed row or the stored parent row has another owner
  | { status: 'no-main-parent' }; // the ephemeral row has no parent id, or its parent is not main

type OwnedRoomLookup =
  | { status: 'missing' }
  | { status: 'not-owned' }
  | { status: 'owned'; room: Doc<'chatroom_rooms'> };

/** Read one chatroom row and confirm the caller owns it. */
async function loadOwnedRoom(
  ctx: DbCtx,
  userId: Id<'users'>,
  chatroomId: Id<'chatroom_rooms'>
): Promise<OwnedRoomLookup> {
  const room = await ctx.db.get('chatroom_rooms', chatroomId);
  if (room === null) return { status: 'missing' };
  if (room.ownerId !== userId) return { status: 'not-owned' };
  return { status: 'owned', room };
}

/** Resolve the stored main parent of one owned non-main room. */
async function resolveStoredMainParent(
  ctx: DbCtx,
  userId: Id<'users'>,
  room: Doc<'chatroom_rooms'>
): Promise<MainParentLookup> {
  const parentChatroomId = room.parentChatroomId;
  if (parentChatroomId === undefined) return { status: 'no-main-parent' };
  const parent = await loadOwnedRoom(ctx, userId, parentChatroomId);
  if (parent.status !== 'owned') return parent;
  if (!isMainChatroom(parent.room)) return { status: 'no-main-parent' };
  return { status: 'resolved', parent: parent.room };
}

/**
 * Resolve the chatroom a caller addresses to the main chatroom that acts as a
 * parent. An owned main chatroom resolves to itself; an owned ephemeral
 * chatroom resolves to its stored main parent. No other row resolves.
 */
export async function resolveMainParentChatroom(
  ctx: DbCtx,
  input: { userId: Id<'users'>; chatroomId: Id<'chatroom_rooms'> }
): Promise<MainParentLookup> {
  const addressed = await loadOwnedRoom(ctx, input.userId, input.chatroomId);
  if (addressed.status !== 'owned') return addressed;
  if (isMainChatroom(addressed.room)) return { status: 'resolved', parent: addressed.room };
  return await resolveStoredMainParent(ctx, input.userId, addressed.room);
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
