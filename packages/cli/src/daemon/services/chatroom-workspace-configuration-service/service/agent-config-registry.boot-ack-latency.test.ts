import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getFunctionName } from 'convex/server';
import { describe, expect, test } from 'vitest';

import { createAgentConfigRegistry } from './agent-config-registry.js';
import { api } from '../../../../api.js';
import { createInboxStateStore } from '../../../infrastructure/inbox/index.js';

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
      { appliedSeq: APPLIED_SEQ, configs: {}, latestSlotKeyByRole: {} }
    );
    const acknowledged: unknown[] = [];
    const afterSeqRequests: number[] = [];
    const backend = {
      query: async (fn: unknown, args: Record<string, unknown>) => {
        const name = getFunctionName(fn as never);
        if (name === getFunctionName(api.daemon.agentConfigInbox.getHead)) return APPLIED_SEQ;
        if (name === getFunctionName(api.daemon.agentConfigInbox.listAfterSeq)) {
          afterSeqRequests.push(Number(args.afterSeq));
          return [];
        }
        throw new Error(`unexpected query ${name}`);
      },
      mutation: async (fn: unknown, args: Record<string, unknown>) => {
        if (
          getFunctionName(fn as never) ===
          getFunctionName(api.daemon.agentConfigInbox.acknowledgeApplied)
        ) {
          acknowledged.push(args.appliedSeq);
          await sleep(ACK_DELAY_MS);
          return { processed: 0 };
        }
        throw new Error('unexpected mutation');
      },
    };
    const registry = createAgentConfigRegistry({
      sessionId: 'session-1',
      machineId: 'machine-1',
      backend,
      store,
    });

    const startedAt = Date.now();
    await registry.start();
    const elapsedMs = Date.now() - startedAt;

    // The cursor is at the head: nothing applies and the backend is not re-acked.
    expect(acknowledged).toEqual([]);
    expect(afterSeqRequests).toEqual([APPLIED_SEQ]);
    // One round trip per already-applied entry would cost APPLIED_SEQ * ACK_DELAY_MS.
    expect(elapsedMs).toBeLessThan(ACK_DELAY_MS * 4);
    expect(registry.state?.('room-1', 'builder')).toBe('absent');
    store.close();
  });
});
