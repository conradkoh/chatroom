import { getFunctionName } from 'convex/server';
import { describe, expect, test, vi } from 'vitest';

import { createConvexAgentConfigGateway } from './convex-agent-config-gateway.js';
import { api } from '../../../../../api.js';

function legacyRow(overrides: Record<string, unknown> = {}) {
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
    status: 'processed',
    createdAt: 456,
    ...overrides,
  };
}

describe('createConvexAgentConfigGateway legacy seed port', () => {
  test('reads pending and latest legacy rows through the config inbox', async () => {
    const query = vi.fn(async (fn: unknown) => {
      const name = getFunctionName(fn as never);
      if (name === getFunctionName(api.daemon.agentConfigInbox.listPending)) {
        return [legacyRow({ status: 'pending' })];
      }
      if (name === getFunctionName(api.daemon.agentConfigInbox.listLatest)) {
        return [legacyRow()];
      }
      throw new Error(`unexpected query ${name}`);
    });
    const gateway = createConvexAgentConfigGateway({
      query,
      mutation: vi.fn(async () => undefined),
    });

    await expect(
      gateway.listPendingAgentConfigEvents({ sessionId: 'session-1', machineId: 'machine-1' })
    ).resolves.toMatchObject([{ eventId: 'event-1', status: 'pending' }]);
    await expect(
      gateway.listLatestAgentConfigEvents({ sessionId: 'session-1', machineId: 'machine-1' })
    ).resolves.toMatchObject([{ eventId: 'event-1', status: 'processed' }]);
  });

  test('parses the processed flag of a legacy acknowledgement', async () => {
    const mutation = vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      expect(getFunctionName(fn as never)).toBe(
        getFunctionName(api.daemon.agentConfigInbox.markProcessed)
      );
      expect(args).toEqual({
        sessionId: 'session-1',
        machineId: 'machine-1',
        eventId: 'event-1',
      });
      return { processed: false };
    });
    const gateway = createConvexAgentConfigGateway({
      query: vi.fn(async () => []),
      mutation,
    });

    await expect(
      gateway.markAgentConfigEventProcessed({
        sessionId: 'session-1',
        machineId: 'machine-1',
        eventId: 'event-1',
      })
    ).resolves.toBe(false);
  });

  test('rejects a malformed legacy acknowledgement payload', async () => {
    const gateway = createConvexAgentConfigGateway({
      query: vi.fn(async () => []),
      mutation: vi.fn(async () => ({ processed: 'yes' })),
    });

    await expect(
      gateway.markAgentConfigEventProcessed({
        sessionId: 'session-1',
        machineId: 'machine-1',
        eventId: 'event-1',
      })
    ).rejects.toThrow('Invalid daemon.agentConfigInbox.markProcessed payload');
  });
});
