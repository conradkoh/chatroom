import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getFunctionName } from 'convex/server';
import { describe, expect, test } from 'vitest';

import { createAgentConfigRegistry } from './agent-config-registry.js';
import { createAgentConfigStreamApplier } from './agent-config-stream-applier.js';
import { api } from '../../../../api.js';
import { createMachineActionStream } from '../../../domain/usecase/sync-machine-action-stream.js';
import { createConvexMachineActionStreamGateway } from '../../../inbound/action-stream/convex-machine-action-stream-gateway.js';
import { createInboxStateStore } from '../../../infrastructure/repository/inbox-state/index.js';
import { createNodeMachineActionRuntime } from '../../../infrastructure/runtime/node-machine-action-runtime.js';

const ACK_DELAY_MS = 10;
const APPLIED_SEQ = 40;

function tempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'chatroom-agent-config-boot-'));
  return join(dir, 'inboxes.sqlite');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('AgentConfigRegistry boot acknowledgement cost', () => {
  test('boot from durable state pays no acknowledgement at or below appliedSeq', async () => {
    const store = createInboxStateStore(tempDbPath());
    store.save(
      { inboxType: 'agent-config', scopeKey: 'machine-1' },
      { configs: {}, latestSlotKeyByRole: {} }
    );
    store.save(
      { inboxType: 'machine-action-stream', scopeKey: 'machine-1' },
      { streamId: 'stream-1', appliedSeq: APPLIED_SEQ }
    );
    const acknowledged: unknown[] = [];
    const afterSeqRequests: number[] = [];
    const backend = {
      query: async (fn: unknown, args: Record<string, unknown>) => {
        const name = getFunctionName(fn as never);
        if (name === getFunctionName(api.daemon.machineActionStream.getHead)) {
          return { streamId: 'stream-1', seq: APPLIED_SEQ, acknowledgedSeq: APPLIED_SEQ };
        }
        if (name === getFunctionName(api.daemon.machineActionStream.listAfterSeq)) {
          afterSeqRequests.push(Number(args.afterSeq));
          return { streamId: 'stream-1', entries: [], hasMore: false };
        }
        throw new Error(`unexpected query ${name}`);
      },
      mutation: async (fn: unknown, args: Record<string, unknown>) => {
        if (
          getFunctionName(fn as never) ===
          getFunctionName(api.daemon.machineActionStream.acknowledge)
        ) {
          expect(args.streamId).toBe('stream-1');
          acknowledged.push(args.appliedSeq);
          await sleep(ACK_DELAY_MS);
          return { streamId: 'stream-1', acknowledgedSeq: Number(args.appliedSeq) };
        }
        throw new Error('unexpected mutation');
      },
    };
    const registry = createAgentConfigRegistry({
      machineId: 'machine-1',
      store,
    });
    const stream = createMachineActionStream({
      machineId: 'machine-1',
      runtime: createNodeMachineActionRuntime(),
      gateway: createConvexMachineActionStreamGateway(backend, 'session-1', 'machine-1'),
      store,
      applier: createAgentConfigStreamApplier(registry),
    });

    const startedAt = Date.now();
    await stream.start();
    const elapsedMs = Date.now() - startedAt;

    // The cursor is at the acknowledged head: nothing applies and nothing is re-acked.
    expect(acknowledged).toEqual([]);
    expect(afterSeqRequests).toEqual([APPLIED_SEQ]);
    // One round trip per already-applied entry would cost APPLIED_SEQ * ACK_DELAY_MS.
    expect(elapsedMs).toBeLessThan(ACK_DELAY_MS * 4);
    expect(registry.state?.('room-1', 'builder')).toBe('absent');
    stream.stop();
    store.close();
  });
});
