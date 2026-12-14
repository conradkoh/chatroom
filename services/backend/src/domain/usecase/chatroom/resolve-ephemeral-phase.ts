/**
 * Resolve one setup row to its current phase.
 *
 * The setup stores only facts. This reads the start request the setup names and
 * derives the phase with the entity rule, so every caller sees the same phase.
 */

import type { Doc } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { deriveEphemeralPhase, type EphemeralSetupPhase } from '../../entities/chatroom';

type DbCtx = QueryCtx | MutationCtx;

/** Derive the child's phase from its current request and setup facts. */
export async function resolveEphemeralPhase(
  ctx: DbCtx,
  setup: Doc<'chatroom_ephemeralSetups'>
): Promise<EphemeralSetupPhase> {
  const request =
    setup.startRequestId === undefined
      ? null
      : await ctx.db.get('chatroom_ephemeralStartRequests', setup.startRequestId);
  return deriveEphemeralPhase({
    requestStatus: request?.status,
    copyCompletedAt: setup.copyCompletedAt,
    machineId: setup.machineId,
    deleteState: setup.deleteState,
  });
}
