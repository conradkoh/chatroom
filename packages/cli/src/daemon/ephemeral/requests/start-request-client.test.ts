import type { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, it } from 'vitest';

import {
  createConvexStartRequestClient,
  type EphemeralStartRequestId,
} from './start-request-client.js';
import { api } from '../../../api.js';
import type { Id } from '../../../api.js';

const SESSION = 'host-session-1' as unknown as SessionId;
const REQUEST_ID = 'request-1' as unknown as EphemeralStartRequestId;
const CHATROOM_ID = 'chatroom-1' as Id<'chatroom_rooms'>;

interface Call {
  name: unknown;
  args: Record<string, unknown>;
}

class FakeBackendClient {
  readonly calls: Call[] = [];
  claimResult: unknown = null;

  async mutation(name: unknown, args: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ name, args });
    if (this.calls.length === 1) return this.claimResult;
    return null;
  }
}

function clientWith(sessionId: SessionId | null = SESSION): {
  client: ReturnType<typeof createConvexStartRequestClient>;
  backend: FakeBackendClient;
} {
  const backend = new FakeBackendClient();
  return {
    backend,
    client: createConvexStartRequestClient({
      getSessionId: async () => sessionId,
      getClient: async () => backend as unknown as ConvexHttpClient,
    }),
  };
}

describe('createConvexStartRequestClient', () => {
  it('claims with the stored session and the host identity', async () => {
    const { client, backend } = clientWith();
    backend.claimResult = { requestId: REQUEST_ID, attemptCount: 1, runDeadline: 100 };

    await expect(
      client.claimNext({ hostId: 'host-1', hostName: 'host-one', servedMachineId: 'machine-1' })
    ).resolves.toEqual({
      requestId: REQUEST_ID,
      attemptCount: 1,
      runDeadline: 100,
    });
    expect(backend.calls).toEqual([
      {
        name: api.ephemeralStarts.claimNext,
        args: {
          sessionId: SESSION,
          hostId: 'host-1',
          hostName: 'host-one',
          servedMachineId: 'machine-1',
        },
      },
    ]);
  });

  it('claims nothing and writes nothing without a stored session', async () => {
    const { client, backend } = clientWith(null);

    await expect(client.claimNext({ hostId: 'host-1', hostName: 'host-one' })).resolves.toBeNull();
    expect(backend.calls).toEqual([]);
  });

  it('refuses every claim-bound call without a stored session', async () => {
    const { client } = clientWith(null);

    await expect(client.renew(REQUEST_ID)).rejects.toThrow('No stored CLI session');
    await expect(
      client.reportStep({ requestId: REQUEST_ID, step: 'prepare-image', state: 'succeeded' })
    ).rejects.toThrow('No stored CLI session');
    await expect(
      client.complete({ requestId: REQUEST_ID, status: 'ready', machineId: 'machine-1' })
    ).rejects.toThrow('No stored CLI session');
  });

  it('renews with the request id', async () => {
    const { client, backend } = clientWith();

    await client.renew(REQUEST_ID);

    expect(backend.calls).toEqual([
      {
        name: api.ephemeralStarts.renew,
        args: { sessionId: SESSION, requestId: REQUEST_ID },
      },
    ]);
  });

  it('reports a step with and without a machine id', async () => {
    const { client, backend } = clientWith();

    await client.reportStep({ requestId: REQUEST_ID, step: 'prepare-image', state: 'succeeded' });
    await client.reportStep({
      requestId: REQUEST_ID,
      step: 'deliver-credentials',
      state: 'running',
      machineId: 'machine-1',
    });

    expect(backend.calls).toEqual([
      {
        name: api.ephemeralStarts.reportStep,
        args: {
          sessionId: SESSION,
          requestId: REQUEST_ID,
          step: 'prepare-image',
          state: 'succeeded',
        },
      },
      {
        name: api.ephemeralStarts.reportStep,
        args: {
          sessionId: SESSION,
          requestId: REQUEST_ID,
          step: 'deliver-credentials',
          state: 'running',
          machineId: 'machine-1',
        },
      },
    ]);
  });

  it('reports the workspace copy and its host path on the setup mutation', async () => {
    const { client, backend } = clientWith();
    await client.markWorkspaceCopied({ chatroomId: CHATROOM_ID });
    await client.markWorkspaceCopied({
      chatroomId: CHATROOM_ID,
      machineId: 'machine-1',
      workingDir: '/Users/proof/.chatroom/fleet/workspaces/chatroom-1',
    });

    expect(backend.calls).toEqual([
      {
        name: api.chatrooms.writeEphemeralWorkspaceCopied,
        args: { sessionId: SESSION, chatroomId: 'chatroom-1' },
      },
      {
        name: api.chatrooms.writeEphemeralWorkspaceCopied,
        args: {
          sessionId: SESSION,
          chatroomId: 'chatroom-1',
          machineId: 'machine-1',
          workingDir: '/Users/proof/.chatroom/fleet/workspaces/chatroom-1',
        },
      },
    ]);
  });

  it('completes a workspace failure without a failed step', async () => {
    const { client, backend } = clientWith();
    await client.complete({
      requestId: REQUEST_ID,
      status: 'failed',
      errorCategory: 'workspace-copy-failed',
    });

    expect(backend.calls).toEqual([
      {
        name: api.ephemeralStarts.complete,
        args: {
          sessionId: SESSION,
          requestId: REQUEST_ID,
          status: 'failed',
          errorCategory: 'workspace-copy-failed',
        },
      },
    ]);
  });

  it('completes ready with the machine id and failed with the category', async () => {
    const { client, backend } = clientWith();

    await client.complete({ requestId: REQUEST_ID, status: 'ready', machineId: 'machine-1' });
    await client.complete({
      requestId: REQUEST_ID,
      status: 'failed',
      errorCategory: 'image-unavailable',
      failedStep: 'prepare-image',
    });

    expect(backend.calls).toEqual([
      {
        name: api.ephemeralStarts.complete,
        args: {
          sessionId: SESSION,
          requestId: REQUEST_ID,
          status: 'ready',
          machineId: 'machine-1',
        },
      },
      {
        name: api.ephemeralStarts.complete,
        args: {
          sessionId: SESSION,
          requestId: REQUEST_ID,
          status: 'failed',
          errorCategory: 'image-unavailable',
          failedStep: 'prepare-image',
        },
      },
    ]);
  });
});
