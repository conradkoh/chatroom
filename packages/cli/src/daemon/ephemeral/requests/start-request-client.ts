/**
 * The host's only backend surface for start requests.
 *
 * The fleet daemon resolves the stored CLI session on every call, because the
 * user may sign in or sign out while the daemon runs. No session means the
 * poller claims nothing and writes no presence row.
 */

import type {
  EphemeralCredentialWarning,
  EphemeralStartError,
  EphemeralStartStepId,
} from '@workspace/backend/src/domain/entities/ephemeral-start.js';
import type { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { createSessionCaller, optionalSession } from './session-call.js';
import { api } from '../../../api.js';
import type { Id } from '../../../api.js';

/** The request id the backend returns at accept time. */
export type EphemeralStartRequestId = Id<'chatroom_ephemeralStartRequests'>;

/** The ephemeral chatroom facts a claimed request needs for its workspace copy. */
export interface ClaimedStartSetup {
  chatroomId: Id<'chatroom_rooms'>;
  parentChatroomId: Id<'chatroom_rooms'>;
  sourceMachineId: string;
  sourceWorkingDir: string;
}

/** The minimal claim the host needs to run one create. */
export interface ClaimedStartRequest {
  requestId: EphemeralStartRequestId;
  attemptCount: number;
  machineId?: string;
  runDeadline?: number;
  /** Present only when the request belongs to an ephemeral chatroom setup. */
  setup?: ClaimedStartSetup;
}

export interface StartRequestClient {
  claimNext(input: {
    hostId: string;
    hostName: string;
    servedMachineId?: string | null;
  }): Promise<ClaimedStartRequest | null>;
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
      | {
          status: 'failed';
          errorCategory: EphemeralStartError;
          failedStep?: EphemeralStartStepId;
        }
    )
  ): Promise<void>;
  /** Report that the setup's workspace copy finished, with its host path. */
  markWorkspaceCopied(input: {
    chatroomId: Id<'chatroom_rooms'>;
    machineId?: string;
    /** The absolute host path the backend registers as the child workspace. */
    workingDir?: string;
  }): Promise<void>;
  /** Report the one non-blocking setup warning the create produced. */
  reportCredentialWarning(input: {
    chatroomId: Id<'chatroom_rooms'>;
    warning: EphemeralCredentialWarning;
  }): Promise<void>;
}

export interface ConvexStartRequestClientDeps {
  getSessionId: () => Promise<SessionId | null>;
  getClient: () => Promise<ConvexHttpClient>;
}

/** Create the only real start-request adapter. */
export function createConvexStartRequestClient(
  deps: ConvexStartRequestClientDeps
): StartRequestClient {
  const withSession = createSessionCaller(deps);

  return {
    async claimNext(input) {
      const session = await optionalSession(deps);
      if (session === null) return null;
      return await session.client.mutation(api.ephemeralStarts.claimNext, {
        sessionId: session.sessionId,
        hostId: input.hostId,
        hostName: input.hostName,
        ...(input.servedMachineId === undefined ? {} : { servedMachineId: input.servedMachineId }),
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
        ...(input.failedStep === undefined ? {} : { failedStep: input.failedStep }),
      });
    },
    async markWorkspaceCopied(input) {
      const { client, sessionId } = await withSession();
      await client.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
        sessionId,
        chatroomId: input.chatroomId,
        ...(input.machineId === undefined ? {} : { machineId: input.machineId }),
        ...(input.workingDir === undefined ? {} : { workingDir: input.workingDir }),
      });
    },
    async reportCredentialWarning(input) {
      const { client, sessionId } = await withSession();
      await client.mutation(api.chatrooms.writeEphemeralCredentialWarning, {
        sessionId,
        chatroomId: input.chatroomId,
        warning: input.warning,
      });
    },
  };
}
