import { getFunctionName } from 'convex/server';
import { describe, expect, test, vi } from 'vitest';

import { createAgentConfigRegistry } from './agent-config-registry.js';
import { api } from '../../../../api.js';

interface Row {
  _id: string;
  _creationTime: number;
  machineId: string;
  chatroomId: string;
  role: string;
  agentType: 'remote';
  agentHarness: string;
  model: string;
  workingDir: string;
  status: 'pending' | 'processed';
  createdAt: number;
}

function row(overrides: Partial<Row> & Pick<Row, '_id' | '_creationTime' | 'workingDir'>): Row {
  return {
    machineId: 'machine-1',
    chatroomId: 'room-1',
    role: 'builder',
    agentType: 'remote',
    agentHarness: 'opencode-sdk',
    model: 'model-default',
    status: 'processed',
    createdAt: overrides._creationTime,
    ...overrides,
  };
}

/**
 * Transport fake at the gateway port. Each query/mutation is matched by the
 * generated API reference so the registry's real wiring is exercised.
 */
function createBackend(seed: { latest: Row[]; pending?: Row[] }) {
  let latest = seed.latest;
  let pending = seed.pending ?? [];
  const processed: string[] = [];
  const backend = {
    query: vi.fn(async (fn: unknown) => {
      const name = getFunctionName(fn as never);
      if (name === getFunctionName(api.daemon.agentConfigInbox.listLatest)) return latest;
      if (name === getFunctionName(api.daemon.agentConfigInbox.listPending)) return pending;
      throw new Error(`unexpected query ${name}`);
    }),
    mutation: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      if (
        getFunctionName(fn as never) === getFunctionName(api.daemon.agentConfigInbox.markProcessed)
      ) {
        processed.push(String(args.eventId));
        return { processed: true };
      }
      throw new Error('unexpected mutation');
    }),
  };
  return {
    backend,
    processed,
    setPending: (rows: Row[]) => {
      pending = rows;
    },
    setLatest: (rows: Row[]) => {
      latest = rows;
    },
  };
}

function createRegistry(backend: ReturnType<typeof createBackend>['backend']) {
  return createAgentConfigRegistry({
    sessionId: 'session-1',
    machineId: 'machine-1',
    backend,
  });
}

describe('AgentConfigRegistry', () => {
  test('rehydrates every directory from the processed replay and keeps the newest role-only entry', async () => {
    const harness = createBackend({
      latest: [
        row({ _id: 'a', _creationTime: 100, workingDir: '/repo/a', model: 'model-a' }),
        row({ _id: 'b', _creationTime: 200, workingDir: '/repo/b', model: 'model-b' }),
      ],
    });
    const registry = createRegistry(harness.backend);

    await registry.start();

    expect(registry.get('room-1', 'builder', '/repo/a')).toMatchObject({ model: 'model-a' });
    expect(registry.get('room-1', 'builder', '/repo/b')).toMatchObject({ model: 'model-b' });
    // Role-only reads resolve to the newest directory.
    expect(registry.get('room-1', 'builder')).toMatchObject({ model: 'model-b' });
    expect(harness.processed).toEqual(['a', 'b']);
  });

  test('an older pending directory event cannot move the role-only pointer backwards', async () => {
    const harness = createBackend({
      latest: [
        row({ _id: 'a', _creationTime: 100, workingDir: '/repo/a', model: 'model-a' }),
        row({ _id: 'b', _creationTime: 200, workingDir: '/repo/b', model: 'model-b' }),
      ],
    });
    const registry = createRegistry(harness.backend);

    await registry.start();
    expect(registry.get('room-1', 'builder')).toMatchObject({ model: 'model-b' });

    // B is newer at 200, but A's pending event at 150 updates A's own slot.
    harness.setPending([
      row({
        _id: 'a2',
        _creationTime: 150,
        workingDir: '/repo/a',
        model: 'model-a2',
        status: 'pending',
      }),
    ]);
    await registry.start();

    expect(registry.get('room-1', 'builder', '/repo/a')).toMatchObject({ model: 'model-a2' });
    expect(registry.get('room-1', 'builder')).toMatchObject({ model: 'model-b' });
    expect(registry.get('room-1', 'builder', '/repo/b')).toMatchObject({ model: 'model-b' });
  });

  test('the live watch boot replay also keeps every directory', async () => {
    const harness = createBackend({
      latest: [
        row({ _id: 'a', _creationTime: 100, workingDir: '/repo/a', model: 'model-a' }),
        row({ _id: 'b', _creationTime: 200, workingDir: '/repo/b', model: 'model-b' }),
      ],
    });
    const registry = createRegistry(harness.backend);
    const wsClient = {
      onUpdate: (
        _query: unknown,
        _args: unknown,
        onData: (rows: Row[]) => void,
        _onError?: (error: unknown) => void
      ) => {
        onData([]);
        return () => {};
      },
    };

    await registry.start(wsClient as never);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(registry.get('room-1', 'builder', '/repo/a')).toMatchObject({ model: 'model-a' });
    expect(registry.get('room-1', 'builder', '/repo/b')).toMatchObject({ model: 'model-b' });
    registry.stop();
  });
});
