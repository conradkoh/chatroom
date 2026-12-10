/**
 * The host's only backend surface for start requests.
 *
 * The fleet daemon resolves the stored CLI session on every call, because the
 * user may sign in or sign out while the daemon runs. No session means the
 * poller claims nothing and writes no presence row.
 */

import type {
  EphemeralStartError,
  EphemeralStartStepId,
} from '@workspace/backend/src/domain/entities/ephemeral-start.js';
import type { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { api } from '../../../api.js';
import type { Id } from '../../../api.js';

/** The request id the backend returns at accept time. */
export type EphemeralStartRequestId = Id<'chatroom_ephemeralStartRequests'>;

/** The minimal claim the host needs to run one create. */
export interface ClaimedStartRequest {
  requestId: EphemeralStartRequestId;
  attemptCount: number;
  machineId?: string;
  runDeadline?: number;
}

export interface StartRequestClient {
  claimNext(input: { hostId: string; hostName: string }): Promise<ClaimedStartRequest | null>;
  renew(requestId: EphemeralStartRequestId): Promise<void>;
  reportStep(input: {
    requestId: EphemeralStartRequestId;
    step: EphemeralStartStepId;
    state: 'running' | 'succeeded' | 'skipped';
    machineId?: string;
  }): Promise<void>;
  complete(
    input: { requestId: EphemeralStartRequestId } & (
      | { status: 'ready'; machineId: string }
      | { status: 'failed'; errorCategory: EphemeralStartError; failedStep: EphemeralStartStepId }
    )
  ): Promise<void>;
}

export interface ConvexStartRequestClientDeps {
  getSessionId: () => Promise<SessionId | null>;
  getClient: () => Promise<ConvexHttpClient>;
}

/** Create the only real start-request adapter. */
export function createConvexStartRequestClient(
  deps: ConvexStartRequestClientDeps
): StartRequestClient {
  async function withSession(): Promise<{
    client: ConvexHttpClient;
    sessionId: SessionId;
  }> {
    const sessionId = await deps.getSessionId();
    if (sessionId === null) {
      throw new Error('No stored CLI session for the backend.');
    }
    return { client: await deps.getClient(), sessionId };
  }

  return {
    async claimNext(input) {
      const sessionId = await deps.getSessionId();
      if (sessionId === null) return null;
      const client = await deps.getClient();
      return await client.mutation(api.ephemeralStarts.claimNext, {
        sessionId,
        hostId: input.hostId,
        hostName: input.hostName,
      });
    },
    async renew(requestId) {
      const { client, sessionId } = await withSession();
      await client.mutation(api.ephemeralStarts.renew, { sessionId, requestId });
    },
    async reportStep(input) {
      const { client, sessionId } = await withSession();
      await client.mutation(api.ephemeralStarts.reportStep, {
        sessionId,
        requestId: input.requestId,
        step: input.step,
        state: input.state,
        ...(input.machineId === undefined ? {} : { machineId: input.machineId }),
      });
    },
    async complete(input) {
      const { client, sessionId } = await withSession();
      if (input.status === 'ready') {
        await client.mutation(api.ephemeralStarts.complete, {
          sessionId,
          requestId: input.requestId,
          status: 'ready',
          machineId: input.machineId,
        });
        return;
      }
      await client.mutation(api.ephemeralStarts.complete, {
        sessionId,
        requestId: input.requestId,
        status: 'failed',
        errorCategory: input.errorCategory,
        failedStep: input.failedStep,
      });
    },
  };
}
