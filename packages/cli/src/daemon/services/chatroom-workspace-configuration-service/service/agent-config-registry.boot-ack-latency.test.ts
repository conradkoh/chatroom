import { getFunctionName } from 'convex/server';
import { describe, expect, test } from 'vitest';

import { createAgentConfigRegistry } from './agent-config-registry.js';
import { api } from '../../../../api.js';

const ACK_DELAY_MS = 10;
const ROW_COUNT = 40;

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

function processedRow(index: number): Row {
  return {
    _id: `event-${index}`,
    _creationTime: index + 1,
    machineId: 'machine-1',
    chatroomId: `room-${index}`,
    role: 'builder',
    agentType: 'remote',
    agentHarness: 'opencode-sdk',
    model: 'model-default',
    workingDir: `/tmp/workspace-${index}`,
    status: 'processed',
    createdAt: index + 1,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('AgentConfigRegistry boot acknowledgement cost', () => {
  test('boot replay does not pay one round trip per already-processed event', async () => {
    const rows = Array.from({ length: ROW_COUNT }, (_, index) => processedRow(index));
    const acknowledged: unknown[] = [];
    const backend = {
      query: async (fn: unknown) => {
        const name = getFunctionName(fn as never);
        if (name === getFunctionName(api.daemon.agentConfigInbox.listLatest)) return rows;
        if (name === getFunctionName(api.daemon.agentConfigInbox.listPending)) return [];
        throw new Error(`unexpected query ${name}`);
      },
      mutation: async (fn: unknown, args: Record<string, unknown>) => {
        if (
          getFunctionName(fn as never) ===
          getFunctionName(api.daemon.agentConfigInbox.markProcessed)
        ) {
          acknowledged.push(args.eventId);
          await sleep(ACK_DELAY_MS);
          return { processed: false };
        }
        throw new Error('unexpected mutation');
      },
    };
    const registry = createAgentConfigRegistry({
      sessionId: 'session-1',
      machineId: 'machine-1',
      backend,
    });

    const startedAt = Date.now();
    await registry.start();
    const elapsedMs = Date.now() - startedAt;

    // Processed rows are already acknowledged: replay must not call markProcessed.
    expect(acknowledged).toEqual([]);
    // One round trip per processed row costs ROW_COUNT * ACK_DELAY_MS (400ms).
    expect(elapsedMs).toBeLessThan(ACK_DELAY_MS * 4);
  });
});
