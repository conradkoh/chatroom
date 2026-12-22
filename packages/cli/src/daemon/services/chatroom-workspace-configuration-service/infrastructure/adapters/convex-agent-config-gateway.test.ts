import { getFunctionName } from 'convex/server';
import { describe, expect, test, vi } from 'vitest';

import { createConvexAgentConfigGateway } from './convex-agent-config-gateway.js';
import { api } from '../../../../../api.js';

describe('createConvexAgentConfigGateway head and acknowledgements', () => {
  test('reads the stream head and returns the cursor processed count', async () => {
    const query = vi.fn(async (_fn: unknown, _args: Record<string, unknown>) => 4);
    const mutation = vi.fn(async (_fn: unknown, _args: Record<string, unknown>) => ({
      processed: 2,
    }));
    const gateway = createConvexAgentConfigGateway({ query, mutation });

    await expect(
      gateway.getAgentConfigHeadSeq({ sessionId: 'session-1', machineId: 'machine-1' })
    ).resolves.toBe(4);
    await expect(
      gateway.acknowledgeAgentConfigApplied({
        sessionId: 'session-1',
        machineId: 'machine-1',
        appliedSeq: 2,
      })
    ).resolves.toBe(2);

    expect(getFunctionName(query.mock.calls[0]?.[0] as never)).toBe(
      getFunctionName(api.daemon.agentConfigInbox.getHead)
    );
    expect(getFunctionName(mutation.mock.calls[0]?.[0] as never)).toBe(
      getFunctionName(api.daemon.agentConfigInbox.acknowledgeApplied)
    );
    expect(mutation.mock.calls[0]?.[1]).toEqual({
      sessionId: 'session-1',
      machineId: 'machine-1',
      appliedSeq: 2,
    });
  });

  test('rejects a malformed head payload instead of reading it as zero', async () => {
    const gateway = createConvexAgentConfigGateway({
      query: vi.fn(async () => 'not-a-number'),
      mutation: vi.fn(async () => undefined),
    });

    await expect(
      gateway.getAgentConfigHeadSeq({ sessionId: 'session-1', machineId: 'machine-1' })
    ).rejects.toThrow('Invalid daemon.agentConfigInbox.getHead payload');
  });

  test('rejects a malformed acknowledgement payload', async () => {
    const gateway = createConvexAgentConfigGateway({
      query: vi.fn(async () => 0),
      mutation: vi.fn(async () => ({ processed: 'yes' })),
    });

    await expect(
      gateway.acknowledgeAgentConfigApplied({
        sessionId: 'session-1',
        machineId: 'machine-1',
        appliedSeq: 2,
      })
    ).rejects.toThrow('Invalid daemon.agentConfigInbox.acknowledgeApplied payload');
  });

  test('parses the processed flag of a legacy acknowledgement', async () => {
    const gateway = createConvexAgentConfigGateway({
      query: vi.fn(async () => 0),
      mutation: vi.fn(async () => ({ processed: false })),
    });

    await expect(
      gateway.markAgentConfigEventProcessed({
        sessionId: 'session-1',
        machineId: 'machine-1',
        eventId: 'event-1',
      })
    ).resolves.toBe(false);
  });
});
