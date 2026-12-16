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
  mutateResult: unknown = null;

  async mutation(name: unknown, args: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ name, args });
    if ('hostId' in args) return this.claimResult;
    return this.mutateResult;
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
    backend.claimResult = {
      requestId: REQUEST_ID,
      attemptCount: 1,
      runDeadline: 100,
      setup: {
        chatroomId: CHATROOM_ID,
        parentChatroomId: CHATROOM_ID,
        sourceMachineId: 'machine-1',
        sourceWorkingDir: '/tmp/source',
      },
    };

    await expect(
      client.claimNext({ hostId: 'host-1', hostName: 'host-one', servedMachineId: 'machine-1' })
    ).resolves.toMatchObject({ requestId: REQUEST_ID, attemptCount: 1, runDeadline: 100 });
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
      client.reportStep({ requestId: REQUEST_ID, step: 'copy-workspace', state: 'succeeded' })
    ).rejects.toThrow('No stored CLI session');
    await expect(client.complete({ requestId: REQUEST_ID, status: 'ready' })).rejects.toThrow(
      'No stored CLI session'
    );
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

  it('reports a step without a machine id', async () => {
    const { client, backend } = clientWith();

    await client.reportStep({ requestId: REQUEST_ID, step: 'copy-workspace', state: 'succeeded' });

    expect(backend.calls).toEqual([
      {
        name: api.ephemeralStarts.reportStep,
        args: {
          sessionId: SESSION,
          requestId: REQUEST_ID,
          step: 'copy-workspace',
          state: 'succeeded',
        },
      },
    ]);
  });

  it('reports the workspace copy and returns the backend registration result', async () => {
    const { client, backend } = clientWith();
    backend.mutateResult = { ok: true, registered: true };
    await expect(
      client.markWorkspaceCopied({
        chatroomId: CHATROOM_ID,
        workingDir: '/Users/proof/.chatroom/fleets/hash/workspaces/chatroom-1',
      })
    ).resolves.toBe(true);

    backend.mutateResult = { ok: true, registered: false };
    await expect(
      client.markWorkspaceCopied({
        chatroomId: CHATROOM_ID,
        workingDir: '/Users/proof/.chatroom/fleets/hash/workspaces/chatroom-1',
      })
    ).resolves.toBe(false);

    expect(backend.calls[0]).toEqual({
      name: api.chatrooms.writeEphemeralWorkspaceCopied,
      args: {
        sessionId: SESSION,
        chatroomId: 'chatroom-1',
        workingDir: '/Users/proof/.chatroom/fleets/hash/workspaces/chatroom-1',
      },
    });
  });

  it('completes ready with no machine id and failed with the category', async () => {
    const { client, backend } = clientWith();

    await client.complete({ requestId: REQUEST_ID, status: 'ready' });
    await client.complete({
      requestId: REQUEST_ID,
      status: 'failed',
      errorCategory: 'workspace-register-failed',
    });

    expect(backend.calls).toEqual([
      {
        name: api.ephemeralStarts.complete,
        args: {
          sessionId: SESSION,
          requestId: REQUEST_ID,
          status: 'ready',
        },
      },
      {
        name: api.ephemeralStarts.complete,
        args: {
          sessionId: SESSION,
          requestId: REQUEST_ID,
          status: 'failed',
          errorCategory: 'workspace-register-failed',
        },
      },
    ]);
  });

  it('reports the credential warning for one chatroom', async () => {
    const { client, backend } = clientWith();

    await client.reportCredentialWarning({ chatroomId: CHATROOM_ID, warning: 'gh-missing' });

    expect(backend.calls).toEqual([
      {
        name: api.chatrooms.writeEphemeralCredentialWarning,
        args: { sessionId: SESSION, chatroomId: 'chatroom-1', warning: 'gh-missing' },
      },
    ]);
  });
});
