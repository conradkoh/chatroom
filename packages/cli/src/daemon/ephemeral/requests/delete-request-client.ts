/**
 * The host's backend surface for ephemeral chatroom deletes.
 *
 * The fleet daemon claims one requested delete for its owner and host, runs the
 * host-side work, then acknowledges. The acknowledgement is the transaction
 * that removes the chatroom rows, so a host failure can never hide a live
 * machine.
 */

import type { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { createSessionCaller, optionalSession } from './session-call.js';
import { api } from '../../../api.js';
import type { Id } from '../../../api.js';

/** One chatroom id the backend returned at create time. */
export type EphemeralChatroomId = Id<'chatroom_rooms'>;

/** The minimal delete claim the host needs. */
export interface ClaimedDelete {
  chatroomId: EphemeralChatroomId;
  machineId?: string;
  attemptCount: number;
}

export interface DeleteRequestClient {
  claimNext(input: { hostId: string }): Promise<ClaimedDelete | null>;
  acknowledge(input: { chatroomId: EphemeralChatroomId }): Promise<void>;
  fail(input: { chatroomId: EphemeralChatroomId; reason: string }): Promise<void>;
}

export interface ConvexDeleteRequestClientDeps {
  getSessionId: () => Promise<SessionId | null>;
  getClient: () => Promise<ConvexHttpClient>;
  /** The stable fleet host id; the acknowledgement must name the claim holder. */
  hostId: string;
}

/** Create the only real delete-request adapter. */
export function createConvexDeleteRequestClient(
  deps: ConvexDeleteRequestClientDeps
): DeleteRequestClient {
  const withSession = createSessionCaller(deps);

  return {
    async claimNext(input) {
      const session = await optionalSession(deps);
      if (session === null) return null;
      return await session.client.mutation(api.ephemeralDeletes.claimNext, {
        sessionId: session.sessionId,
        hostId: input.hostId,
      });
    },
    async acknowledge(input) {
      const { client, sessionId } = await withSession();
      await client.mutation(api.chatrooms.writeEphemeralDeleteAcknowledged, {
        sessionId,
        chatroomId: input.chatroomId,
        hostId: deps.hostId,
      });
    },
    async fail(input) {
      const { client, sessionId } = await withSession();
      await client.mutation(api.chatrooms.writeEphemeralDeleteFailed, {
        sessionId,
        chatroomId: input.chatroomId,
        hostId: deps.hostId,
        reason: input.reason,
      });
    },
  };
}
