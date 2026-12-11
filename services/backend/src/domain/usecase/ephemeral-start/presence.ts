/**
 * Fleet-host presence for the ephemeral create gate.
 *
 * The picker enables "New ephemeral chatroom" only when the owner has a host
 * whose last-seen time is inside the slice 4 window. The read is bounded: the
 * gate needs presence, not a full inventory.
 *
 * Host presence is the only signal the UI has. It never claims Docker is
 * unavailable, because presence and capability are different questions.
 */

import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { FLEET_HOST_PRESENCE_WINDOW_MS } from '../../entities/ephemeral-start';

/** How many of the owner's fresh presence rows one read inspects. */
const PRESENCE_SCAN_LIMIT = 50;

type DbCtx = QueryCtx | MutationCtx;

export interface FleetHostPresence {
  /** True when at least one of the owner's hosts is inside the window. */
  connected: boolean;
  /** How many of the owner's hosts are inside the window. Bounded by the scan. */
  hostCount: number;
}

/**
 * The owner's hosts inside the presence window, newest first. Both the create
 * gate and the ephemeral eligibility rule ask this one question.
 *
 * The index scopes the read to one owner, so a burst of fresher rows from other
 * owners never displaces the caller's hosts.
 */
export async function listFreshOwnedHosts(
  ctx: DbCtx,
  input: { userId: Id<'users'>; now: number }
): Promise<Doc<'chatroom_fleetHosts'>[]> {
  return await ctx.db
    .query('chatroom_fleetHosts')
    .withIndex('by_userId_lastSeenAt', (q) =>
      q.eq('userId', input.userId).gt('lastSeenAt', input.now - FLEET_HOST_PRESENCE_WINDOW_MS)
    )
    .order('desc')
    .take(PRESENCE_SCAN_LIMIT);
}

/** The one presence rule. Callers must have authenticated the user first. */
export async function getFleetHostPresence(
  ctx: DbCtx,
  input: { userId: Id<'users'>; now: number }
): Promise<FleetHostPresence> {
  const hosts = await listFreshOwnedHosts(ctx, input);
  return { connected: hosts.length > 0, hostCount: hosts.length };
}
