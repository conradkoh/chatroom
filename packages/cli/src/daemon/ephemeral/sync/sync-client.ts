/**
 * Mirror client port and its Convex adapter.
 *
 * The sync service depends on `MachineSyncClient`, never on Convex directly.
 * The adapter resolves the stored CLI session on every call, because the user
 * may sign in or out while the daemon runs. No session is retryable: the
 * outbox keeps the entry and the next beat tries again.
 */

import type { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { MachineSyncRetryable } from './failure.js';
import type { OutboxPayload } from './outbox-entry-schema.js';
import { api } from '../../../api.js';

export interface MachineSyncClient {
  /** True when the CLI holds a stored session for the current backend. */
  hasSession(): Promise<boolean>;
  writeEphemeralMachine(
    input: { machineId: string } & OutboxPayload
  ): Promise<{ status: 'written' | 'skipped' }>;
  deleteEphemeralMachine(machineId: string): Promise<{ status: 'deleted' | 'already_deleted' }>;
}

export interface ConvexMachineSyncClientDeps {
  /** Read the stored session for the current Convex URL. */
  getSessionId: () => Promise<SessionId | null>;
  /** The lazy Convex HTTP client for the current Convex URL. */
  getClient: () => Promise<ConvexHttpClient>;
}

/** Create the only real mirror adapter. */
export function createConvexMachineSyncClient(
  deps: ConvexMachineSyncClientDeps
): MachineSyncClient {
  async function withSession(): Promise<{
    client: ConvexHttpClient;
    sessionId: SessionId;
  }> {
    const sessionId = await deps.getSessionId();
    if (sessionId === null) {
      throw new MachineSyncRetryable('No stored CLI session for the backend.');
    }
    return { client: await deps.getClient(), sessionId };
  }

  return {
    async hasSession() {
      return (await deps.getSessionId()) !== null;
    },
    async writeEphemeralMachine(input) {
      const { client, sessionId } = await withSession();
      return await client.mutation(api.machines.writeEphemeralMachine, {
        sessionId,
        machineId: input.machineId,
        hostname: input.hostname,
        os: input.os,
        fleetState: input.fleetState,
        fleetImage: input.fleetImage,
        fleetCreatedAt: input.fleetCreatedAt,
      });
    },
    async deleteEphemeralMachine(machineId) {
      const { client, sessionId } = await withSession();
      return await client.mutation(api.machines.deleteEphemeralMachine, {
        sessionId,
        machineId,
      });
    },
  };
}
