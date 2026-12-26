import type { ConvexClient } from 'convex/browser';
import { describe, expect, it, vi } from 'vitest';

import { startFileTreeReleaseRequestSubscriber } from './file-tree-release-request.js';
import type { PendingRowHandler } from '../contract.js';

const SESSION_ID = 'session-test';
const MACHINE_ID = 'machine-test';

function createMockWsClient() {
  const callbacks: ((result: unknown) => void)[] = [];
  const wsClient = {
    onUpdate: vi.fn((_query, _args, onUpdate) => {
      callbacks.push(onUpdate);
      return vi.fn();
    }),
    query: vi.fn().mockResolvedValue([]),
  } as unknown as ConvexClient;

  return {
    wsClient,
    emitHead: (result: unknown) => callbacks.forEach((callback) => callback(result)),
  };
}

function startSubscriber(
  wsClient: ConvexClient,
  onDrain: PendingRowHandler
): ReturnType<typeof startFileTreeReleaseRequestSubscriber> {
  return startFileTreeReleaseRequestSubscriber(
    { wsClient, sessionId: SESSION_ID, machineId: MACHINE_ID },
    onDrain
  );
}

describe('file-tree release subscriber', () => {
  it('drains once for a revision and again when the revision changes', async () => {
    const onDrain = vi.fn(async () => {});
    const mock = createMockWsClient();
    const handle = startSubscriber(mock.wsClient, onDrain);

    mock.emitHead({ revision: 1 });
    mock.emitHead({ revision: 1 });
    mock.emitHead({ revision: 2 });
    await handle.stop();

    expect(onDrain).toHaveBeenCalledTimes(2);
  });

  it('does not query pending release rows on startup', async () => {
    const onDrain = vi.fn(async () => {});
    const mock = createMockWsClient();
    const handle = startSubscriber(mock.wsClient, onDrain);

    await handle.stop();

    expect(mock.wsClient.query).not.toHaveBeenCalled();
  });

  it('resets the revision after the head disappears', async () => {
    const onDrain = vi.fn(async () => {});
    const mock = createMockWsClient();
    const handle = startSubscriber(mock.wsClient, onDrain);

    mock.emitHead({ revision: 1 });
    mock.emitHead(null);
    mock.emitHead({ revision: 1 });
    await handle.stop();

    expect(onDrain).toHaveBeenCalledTimes(2);
  });
});
