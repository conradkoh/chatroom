import type { ConvexHttpClient } from 'convex/browser';
import { ConvexError } from 'convex/values';
import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, it } from 'vitest';

import { createConvexMachineCredentialClient } from './machine-credential-client.js';
import { api } from '../../../api.js';
import { FleetCauseError } from '../runtime/errors.js';

const BACKEND = 'http://127.0.0.1:3210';
const HOST_SESSION = 'host-session-1' as unknown as SessionId;

interface Call {
  name: unknown;
  args: Record<string, unknown>;
}

/** The adapter calls only `mutation`, so this fake isolates that one call. */
class FakeBackendClient {
  readonly calls: Call[] = [];
  failure: unknown = null;
  result: unknown = { credential: 'crm_minted' };

  async mutation(name: unknown, args: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ name, args });
    if (this.failure !== null) throw this.failure;
    return this.result;
  }
}

function clientWith(options: { sessionId?: SessionId | null; backend?: FakeBackendClient } = {}): {
  client: ReturnType<typeof createConvexMachineCredentialClient>;
  backend: FakeBackendClient;
} {
  const backend = options.backend ?? new FakeBackendClient();
  const sessionId = options.sessionId === undefined ? HOST_SESSION : options.sessionId;
  return {
    backend,
    client: createConvexMachineCredentialClient({
      getSessionId: async () => sessionId,
      // The real dependency is a Convex client; only `mutation` crosses the port.
      getClient: async () => backend as unknown as ConvexHttpClient,
      getConvexUrl: () => BACKEND,
    }),
  };
}

async function captureFailure(promise: Promise<unknown>): Promise<FleetCauseError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(FleetCauseError);
    return error as FleetCauseError;
  }
  throw new Error('Expected the operation to fail');
}

describe('createConvexMachineCredentialClient', () => {
  it('mints one credential for the machine id with the host session', async () => {
    const { client, backend } = clientWith();

    await expect(client.mint({ machineId: 'machine-0001' })).resolves.toEqual({
      credential: 'crm_minted',
    });
    expect(backend.calls).toEqual([
      {
        name: api.machines.createMachineCredential,
        args: { sessionId: HOST_SESSION, machineId: 'machine-0001' },
      },
    ]);
  });

  it('refuses a mint without a host session and names the login command', async () => {
    const { client, backend } = clientWith({ sessionId: null });

    const failure = await captureFailure(client.mint({ machineId: 'machine-0001' }));

    expect(failure.cause).toBe('backend-unavailable');
    expect(failure.message).toContain(`Not signed in for ${BACKEND}`);
    expect(failure.hints.join('\n')).toContain('chatroom auth login');
    expect(backend.calls).toEqual([]);
  });

  it('maps an unreachable backend to one actionable failure', async () => {
    const backend = new FakeBackendClient();
    backend.failure = new Error('fetch failed');
    const { client } = clientWith({ backend });

    const failure = await captureFailure(client.mint({ machineId: 'machine-0001' }));

    expect(failure.cause).toBe('backend-unavailable');
    expect(failure.message).toBe(`Cannot reach the backend at ${BACKEND}.`);
    expect(failure.hints.join('\n')).toContain('Check that the backend is running');
  });

  it('keeps the backend message when the mint is refused', async () => {
    const backend = new FakeBackendClient();
    backend.failure = new ConvexError({
      code: 'NOT_AUTHORIZED_MACHINE',
      message: 'Not authorized for this machine',
    });
    const { client } = clientWith({ backend });

    const failure = await captureFailure(client.mint({ machineId: 'machine-0001' }));

    expect(failure.cause).toBe('backend-unavailable');
    expect(failure.message).toContain('Cannot mint a machine credential: Not authorized');
  });

  it('deletes the ephemeral row to revoke the credential', async () => {
    const { client, backend } = clientWith();

    await client.revoke('machine-0001');

    expect(backend.calls).toEqual([
      {
        name: api.machines.deleteEphemeralMachine,
        args: { sessionId: HOST_SESSION, machineId: 'machine-0001' },
      },
    ]);
  });

  it('refuses a revoke without a host session', async () => {
    const { client, backend } = clientWith({ sessionId: null });

    const failure = await captureFailure(client.revoke('machine-0001'));

    expect(failure.cause).toBe('backend-unavailable');
    expect(backend.calls).toEqual([]);
  });
});
