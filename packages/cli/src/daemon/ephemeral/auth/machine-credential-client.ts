/**
 * The host-side machine credential client.
 *
 * Create uses it for two calls. `mint` asks the backend for one credential for
 * the new machine id. `revoke` deletes the ephemeral machine row through the
 * host delete path, which revokes the credential in the same transaction. A
 * rollback uses `revoke` so a failed create never leaves a working token.
 *
 * The raw credential never leaves this module except to the caller that writes
 * it into the read-only host file. Nothing here logs it.
 */

import type { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { api } from '../../../api.js';
import { formatAuthLoginCommand } from '../../../utils/cli-command-formatting.js';
import { getErrorMessage } from '../../../utils/convex-error.js';
import { isNetworkError } from '../../../utils/error-formatting.js';
import { FleetCauseError } from '../runtime/errors.js';

export interface MachineCredentialClient {
  /** Mint one credential for one machine id with the stored host session. */
  mint(input: { machineId: string }): Promise<{ credential: string }>;
  /** Delete the ephemeral row, which revokes the machine credential. */
  revoke(machineId: string): Promise<void>;
  /** Report the stored host session as active, revoked or not observable. */
  validateHostSession(): Promise<'active' | 'revoked' | 'unknown'>;
}

export interface ConvexMachineCredentialClientDeps {
  getSessionId: () => Promise<SessionId | null>;
  getClient: () => Promise<ConvexHttpClient>;
  getConvexUrl: () => string;
}

function backendFailure(message: string, hints: string[]): FleetCauseError {
  return new FleetCauseError('backend-unavailable', message, hints);
}

/** Create the only real credential client. */
export function createConvexMachineCredentialClient(
  deps: ConvexMachineCredentialClientDeps
): MachineCredentialClient {
  async function withSession(): Promise<{
    client: ConvexHttpClient;
    sessionId: SessionId;
    url: string;
  }> {
    const url = deps.getConvexUrl();
    const sessionId = await deps.getSessionId();
    if (sessionId === null) {
      throw backendFailure(
        `Not signed in for ${url}. Create needs a host CLI session to mint the machine credential.`,
        [`Run: ${formatAuthLoginCommand(url)}`]
      );
    }
    return { client: await deps.getClient(), sessionId, url };
  }

  return {
    async mint(input) {
      const { client, sessionId, url } = await withSession();
      try {
        return await client.mutation(api.machines.createMachineCredential, {
          sessionId,
          machineId: input.machineId,
        });
      } catch (error) {
        if (isNetworkError(error)) {
          throw backendFailure(`Cannot reach the backend at ${url}.`, [
            `Run: ${formatAuthLoginCommand(url)}`,
            'Check that the backend is running and retry.',
          ]);
        }
        throw backendFailure(`Cannot mint a machine credential: ${getErrorMessage(error)}`, [
          'Check the backend deployment and retry the create.',
        ]);
      }
    },
    async revoke(machineId) {
      const { client, sessionId } = await withSession();
      await client.mutation(api.machines.deleteEphemeralMachine, { sessionId, machineId });
    },
    async validateHostSession() {
      const sessionId = await deps.getSessionId();
      if (sessionId === null) return 'unknown';
      try {
        const client = await deps.getClient();
        const result = await client.query(api.cliAuth.validateSession, { sessionId });
        return result.valid ? 'active' : 'revoked';
      } catch {
        // A network or backend failure cannot prove a revocation.
        return 'unknown';
      }
    },
  };
}
