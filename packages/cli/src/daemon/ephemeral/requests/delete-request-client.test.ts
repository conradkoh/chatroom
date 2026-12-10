import type { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, it } from 'vitest';

import { createConvexDeleteRequestClient } from './delete-request-client.js';
import { api } from '../../../api.js';

const SESSION = 'host-session-1' as unknown as SessionId;
const CHATROOM_ID = 'chatroom-1' as never;

interface Call {
  name: unknown;
  args: Record<string, unknown>;
}

class FakeBackendClient {
  readonly calls: Call[] = [];
  claimResult: unknown = null;

  async mutation(name: unknown, args: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ name, args });
    return this.claimResult;
  }
}

function clientWith(sessionId: SessionId | null = SESSION) {
  const backend = new FakeBackendClient();
  return {
    backend,
    client: createConvexDeleteRequestClient({
      getSessionId: async () => sessionId,
      getClient: async () => backend as unknown as ConvexHttpClient,
      hostId: 'host-1',
    }),
  };
}

describe('createConvexDeleteRequestClient', () => {
  it('claims with the stored session and the host id', async () => {
    const { client, backend } = clientWith();
    backend.claimResult = { chatroomId: CHATROOM_ID, attemptCount: 1 };

    await expect(client.claimNext({ hostId: 'host-1' })).resolves.toEqual({
      chatroomId: CHATROOM_ID,
      attemptCount: 1,
    });
    expect(backend.calls).toEqual([
      {
        name: api.ephemeralDeletes.claimNext,
        args: { sessionId: SESSION, hostId: 'host-1' },
      },
    ]);
  });

  it('claims nothing without a session', async () => {
    const { client, backend } = clientWith(null);
    await expect(client.claimNext({ hostId: 'host-1' })).resolves.toBeNull();
    expect(backend.calls).toEqual([]);
  });

  it('acknowledges and fails with the claim holder host id', async () => {
    const { client, backend } = clientWith();

    await client.acknowledge({ chatroomId: CHATROOM_ID });
    await client.fail({ chatroomId: CHATROOM_ID, reason: 'container stuck' });

    expect(backend.calls).toEqual([
      {
        name: api.chatrooms.writeEphemeralDeleteAcknowledged,
        args: { sessionId: SESSION, chatroomId: CHATROOM_ID, hostId: 'host-1' },
      },
      {
        name: api.chatrooms.writeEphemeralDeleteFailed,
        args: {
          sessionId: SESSION,
          chatroomId: CHATROOM_ID,
          hostId: 'host-1',
          reason: 'container stuck',
        },
      },
    ]);
  });

  it('refuses claim-bound calls without a session', async () => {
    const { client } = clientWith(null);
    await expect(client.acknowledge({ chatroomId: CHATROOM_ID })).rejects.toThrow(
      'No stored CLI session'
    );
    await expect(client.fail({ chatroomId: CHATROOM_ID, reason: 'x' })).rejects.toThrow(
      'No stored CLI session'
    );
  });
});
