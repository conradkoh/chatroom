import type { ConvexClient } from 'convex/browser';
import { describe, expect, it, vi } from 'vitest';

import { startFileContentRequestSubscriber } from './file-content-request.js';
import { startFileTreeRequestSubscriber } from './file-tree-request.js';
import { startFileWriteRequestSubscriber } from './file-write-request.js';

const FILE_TREE_REQUEST_ID = 'file_tree_req_1';
const FILE_CONTENT_REQUEST_ID = 'file_content_req_1';
const FILE_WRITE_REQUEST_ID = 'file_write_req_1';
const SESSION_ID = 'session-test';
const MACHINE_ID = 'machine-test';

function createMockWsClient() {
  const callbacks: ((result: unknown) => void)[] = [];

  const wsClient = {
    onUpdate: vi.fn((_query, _args, onUpdate) => {
      callbacks.push(onUpdate);
      return vi.fn();
    }),
    query: vi.fn().mockResolvedValue(null),
    mutation: vi.fn().mockResolvedValue(null),
  } as unknown as ConvexClient;

  return {
    wsClient,
    emitUpdate: (result: unknown) => {
      for (const callback of callbacks) {
        callback(result);
      }
    },
  };
}

describe('file v2 subscribers', () => {
  it('file-tree subscriber drains for a pending request', async () => {
    const onDrain = vi.fn(async () => {});
    const { wsClient, emitUpdate } = createMockWsClient();

    const handle = startFileTreeRequestSubscriber(
      { wsClient, sessionId: SESSION_ID, machineId: MACHINE_ID },
      onDrain
    );

    emitUpdate([{ _id: FILE_TREE_REQUEST_ID }]);
    await handle.stop();

    expect(onDrain).toHaveBeenCalledTimes(1);
  });

  it('file-tree subscriber drains again when pending request updatedAt changes', async () => {
    const onDrain = vi.fn(async () => {});
    const { wsClient, emitUpdate } = createMockWsClient();

    const handle = startFileTreeRequestSubscriber(
      { wsClient, sessionId: SESSION_ID, machineId: MACHINE_ID },
      onDrain
    );

    emitUpdate([
      {
        _id: FILE_TREE_REQUEST_ID,
        workingDir: '/repo',
        force: true,
        updatedAt: 1,
      },
    ]);
    emitUpdate([
      {
        _id: FILE_TREE_REQUEST_ID,
        workingDir: '/repo',
        force: true,
        updatedAt: 2,
      },
    ]);
    await handle.stop();

    expect(onDrain).toHaveBeenCalledTimes(2);
  });

  it('file-content subscriber drains for a pending request', async () => {
    const onDrain = vi.fn(async () => {});
    const { wsClient, emitUpdate } = createMockWsClient();

    const handle = startFileContentRequestSubscriber(
      { wsClient, sessionId: SESSION_ID, machineId: MACHINE_ID },
      onDrain
    );

    emitUpdate([{ _id: FILE_CONTENT_REQUEST_ID }]);
    await handle.stop();

    expect(onDrain).toHaveBeenCalledTimes(1);
  });

  it('file-write subscriber drains for a pending request', async () => {
    const onDrain = vi.fn(async () => {});
    const { wsClient, emitUpdate } = createMockWsClient();

    const handle = startFileWriteRequestSubscriber(
      { wsClient, sessionId: SESSION_ID, machineId: MACHINE_ID },
      onDrain
    );

    emitUpdate([{ _id: FILE_WRITE_REQUEST_ID }]);
    await handle.stop();

    expect(onDrain).toHaveBeenCalledTimes(1);
  });

  it('file-content subscriber drains again when pending request updatedAt changes', async () => {
    const onDrain = vi.fn(async () => {});
    const { wsClient, emitUpdate } = createMockWsClient();
    const handle = startFileContentRequestSubscriber(
      { wsClient, sessionId: SESSION_ID, machineId: MACHINE_ID },
      onDrain
    );
    emitUpdate([
      { _id: FILE_CONTENT_REQUEST_ID, workingDir: '/repo', filePath: 'a.ts', updatedAt: 1 },
    ]);
    emitUpdate([
      { _id: FILE_CONTENT_REQUEST_ID, workingDir: '/repo', filePath: 'a.ts', updatedAt: 2 },
    ]);
    await handle.stop();
    expect(onDrain).toHaveBeenCalledTimes(2);
  });

  it('file-write subscriber drains again when revision changes', async () => {
    const onDrain = vi.fn(async () => {});
    const { wsClient, emitUpdate } = createMockWsClient();
    const handle = startFileWriteRequestSubscriber(
      { wsClient, sessionId: SESSION_ID, machineId: MACHINE_ID },
      onDrain
    );
    emitUpdate([
      {
        _id: FILE_WRITE_REQUEST_ID,
        workingDir: '/repo',
        filePath: 'b.ts',
        revision: 1,
        updatedAt: 1,
      },
    ]);
    emitUpdate([
      {
        _id: FILE_WRITE_REQUEST_ID,
        workingDir: '/repo',
        filePath: 'b.ts',
        revision: 2,
        updatedAt: 2,
      },
    ]);
    await handle.stop();
    expect(onDrain).toHaveBeenCalledTimes(2);
  });
});
