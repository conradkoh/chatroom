import { getFunctionName } from 'convex/server';
import { describe, expect, test, vi } from 'vitest';

import { createConvexMachineActionStreamGateway } from './convex-machine-action-stream-gateway.js';
import { api } from '../../../api.js';

function configRow(overrides: Record<string, unknown> = {}) {
  return {
    _id: 'event-1',
    _creationTime: 123,
    machineId: 'machine-1',
    chatroomId: 'room-1',
    role: 'builder',
    agentType: 'remote',
    agentHarness: 'opencode-sdk',
    model: 'model-a',
    workingDir: '/repo/a',
    status: 'pending',
    createdAt: 456,
    seq: 1,
    ...overrides,
  };
}

describe('createConvexMachineActionStreamGateway', () => {
  test('reads the bound stream identity, lists entries after the cursor, and acknowledges the bound identity', async () => {
    const query = vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      const name = getFunctionName(fn as never);
      if (name === getFunctionName(api.daemon.machineActionStream.getHead)) {
        return { streamId: 'stream-1', seq: 3, acknowledgedSeq: 1 };
      }
      if (name === getFunctionName(api.daemon.machineActionStream.listAfterSeq)) {
        expect(args).toEqual({
          sessionId: 'session-1',
          machineId: 'machine-1',
          afterSeq: 1,
          limit: 10,
        });
        return {
          streamId: 'stream-1',
          entries: [{ seq: 2, kind: 'agent_config', event: configRow({ seq: 2 }) }],
          hasMore: false,
        };
      }
      throw new Error(`unexpected query ${name}`);
    });
    const mutation = vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      expect(getFunctionName(fn as never)).toBe(
        getFunctionName(api.daemon.machineActionStream.acknowledge)
      );
      expect(args).toEqual({
        sessionId: 'session-1',
        machineId: 'machine-1',
        streamId: 'stream-1',
        appliedSeq: 2,
      });
      return { streamId: 'stream-1', acknowledgedSeq: 2 };
    });
    const gateway = createConvexMachineActionStreamGateway(
      { query, mutation },
      'session-1',
      'machine-1'
    );

    await expect(gateway.getHead()).resolves.toEqual({
      streamId: 'stream-1',
      seq: 3,
      acknowledgedSeq: 1,
    });
    const page = await gateway.listAfterSeq(1, 10);
    expect(page.streamId).toBe('stream-1');
    expect(page.entries).toEqual([
      {
        seq: 2,
        kind: 'agent_config',
        event: {
          eventId: 'event-1',
          seq: 2,
          _creationTime: 123,
          machineId: 'machine-1',
          chatroomId: 'room-1',
          role: 'builder',
          agentType: 'remote',
          agentHarness: 'opencode-sdk',
          model: 'model-a',
          workingDir: '/repo/a',
        },
      },
    ]);
    expect(page.hasMore).toBe(false);
    await expect(gateway.acknowledge('stream-1', 2)).resolves.toEqual({
      streamId: 'stream-1',
      acknowledgedSeq: 2,
    });
  });

  test('sends a null stream identity when the machine has no stream head yet', async () => {
    const mutation = vi.fn(async (_fn: unknown, args: Record<string, unknown>) => {
      expect(args).toEqual({
        sessionId: 'session-1',
        machineId: 'machine-1',
        streamId: null,
        appliedSeq: 0,
      });
      return { streamId: null, acknowledgedSeq: 0 };
    });
    const gateway = createConvexMachineActionStreamGateway(
      {
        query: vi.fn(async () => ({ streamId: null, seq: 0, acknowledgedSeq: 0 })),
        mutation,
      },
      'session-1',
      'machine-1'
    );

    await expect(gateway.getHead()).resolves.toEqual({
      streamId: null,
      seq: 0,
      acknowledgedSeq: 0,
    });
    await expect(gateway.acknowledge(null, 0)).resolves.toEqual({
      streamId: null,
      acknowledgedSeq: 0,
    });
  });

  test('rejects a malformed head payload instead of reading it as zero', async () => {
    const gateway = createConvexMachineActionStreamGateway(
      {
        query: vi.fn(async () => 4),
        mutation: vi.fn(async () => undefined),
      },
      'session-1',
      'machine-1'
    );

    await expect(gateway.getHead()).rejects.toThrow();
  });

  test('rejects a malformed acknowledge payload', async () => {
    const gateway = createConvexMachineActionStreamGateway(
      {
        query: vi.fn(async () => ({ streamId: null, seq: 0, acknowledgedSeq: 0 })),
        mutation: vi.fn(async () => ({ acknowledgedSeq: 'yes' })),
      },
      'session-1',
      'machine-1'
    );

    await expect(gateway.acknowledge(null, 0)).rejects.toThrow();
  });

  test('rejects an unknown entry kind instead of skipping it', async () => {
    const gateway = createConvexMachineActionStreamGateway(
      {
        query: vi.fn(async () => ({
          streamId: 'stream-1',
          entries: [{ seq: 1, kind: 'agent_command', event: {} }],
          hasMore: false,
        })),
        mutation: vi.fn(async () => undefined),
      },
      'session-1',
      'machine-1'
    );

    await expect(gateway.listAfterSeq(0, 10)).rejects.toThrow();
  });
});
