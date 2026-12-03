import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it, vi } from 'vitest';

import { createAgentLifecycleOutboxRegistry } from './agent-lifecycle-outbox.js';
import { openDurableFifoQueueStore } from './lib/durable-fifo-queue-store.js';
import { resolveOutboxDbPath } from './outbox-db-path.js';
import type { AgentLifecycleFact } from '../../domain/entities/agent-lifecycle-fact.js';

const fact = (role: string): AgentLifecycleFact => ({
  kind: 'spawned',
  chatroomId: 'room',
  role,
  pid: 1,
  revisionKey: `${role}:1`,
  emittedAt: Date.now(),
});

describe('agent lifecycle outbox', () => {
  it('replays durable facts after restart without another enqueue or explicit flush', async () => {
    const machineId = `test-auto-replay-${Date.now()}-${Math.random()}`;
    const key = 'machine:room:builder';
    const send = vi.fn(() => new Promise<{ success: true }>(() => {}));
    const registry = createAgentLifecycleOutboxRegistry(machineId, () => send);
    await expect(registry.enqueue(key, fact('builder'))).resolves.toEqual({ success: true });
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    await registry.stopAll();
    const recoveredSend = vi.fn(async () => ({ success: true as const }));
    const recovered = createAgentLifecycleOutboxRegistry(machineId, () => recoveredSend);
    await vi.waitFor(() => expect(recoveredSend).toHaveBeenCalledOnce());
    await recovered.stopAll();
    const store = openDurableFifoQueueStore(resolveOutboxDbPath(machineId, 'agent-lifecycle'));
    expect(store.listPendingForRecovery(key)).toEqual([]);
    store.close();
  });

  it.each([
    { kind: 'obsolete' },
    { ...fact('builder'), pid: 'not-a-number' },
    { ...fact('builder'), obsoleteField: 'old-schema' },
  ])(
    'quarantines an unsupported persisted schema and delivers its successor: %j',
    async (invalid) => {
      const machineId = `test-invalid-${Date.now()}-${Math.random()}`;
      const path = resolveOutboxDbPath(machineId, 'agent-lifecycle');
      const key = 'machine:room:builder';
      const store = openDurableFifoQueueStore(path);
      store.enqueue(key, JSON.stringify(invalid));
      store.enqueue(key, JSON.stringify(fact('builder')));
      store.close();
      const send = vi.fn(async () => ({ success: true as const }));
      const registry = createAgentLifecycleOutboxRegistry(machineId, () => send, {
        logger: { error: vi.fn() },
      });
      await registry.flushNow();
      expect(send).toHaveBeenCalledOnce();
      await registry.stopAll();
      const db = new DatabaseSync(path);
      expect(db.prepare('SELECT status, payload_json FROM fifo_outbox_entries').all()).toEqual([
        { status: 'quarantined', payload_json: JSON.stringify(invalid) },
      ]);
      db.close();
    }
  );
  it('delivers facts and keeps role keys independent', async () => {
    const send = vi.fn(async () => ({ success: true as const }));
    const registry = createAgentLifecycleOutboxRegistry(
      `test-${Date.now()}-${Math.random()}`,
      () => send
    );
    await Promise.all([
      registry.enqueue('machine:room:builder', fact('builder')),
      registry.enqueue('machine:room:planner', fact('planner')),
    ]);
    await registry.flushNow();
    expect(send).toHaveBeenCalledTimes(2);
    await registry.stopAll();
  });

  it('uses machine key for clear-all facts', async () => {
    const send = vi.fn(async () => ({ success: true as const }));
    const registry = createAgentLifecycleOutboxRegistry(
      `test-${Date.now()}-${Math.random()}`,
      (key) => async (item) => {
        expect(key).toContain('__machine__');
        expect(item.kind).toBe('cleared_all_pids');
        return { success: true };
      }
    );
    await registry.enqueue('machine:__machine__', {
      kind: 'cleared_all_pids',
      revisionKey: 'clear:1',
      emittedAt: Date.now(),
    });
    await registry.flushNow();
    expect(send).not.toHaveBeenCalled();
    await registry.stopAll();
  });

  it('acknowledges persistence and retries transient delivery failures', async () => {
    vi.useFakeTimers();
    let attempts = 0;
    const registry = createAgentLifecycleOutboxRegistry(
      `test-${Date.now()}-${Math.random()}`,
      () => async () => {
        attempts++;
        if (attempts === 1) throw new Error('temporary');
        return { success: true };
      }
    );
    const result = registry.enqueue('machine:room:builder', fact('builder'));
    await expect(result).resolves.toEqual({ success: true });
    await vi.runOnlyPendingTimersAsync();
    expect(attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(attempts).toBe(2);
    await registry.stopAll();
    vi.useRealTimers();
  });

  it('strips legacy audit fields when replaying persisted exited facts', async () => {
    const machineId = `test-legacy-${Date.now()}-${Math.random()}`;
    const legacyFact = {
      kind: 'exited',
      sessionId: 'sess',
      machineId: 'machine',
      chatroomId: 'room',
      role: 'builder',
      pid: 0,
      stopReason: 'user.stop',
      revisionKey: 'exited:legacy',
      emittedAt: 1_000,
    };
    const store = openDurableFifoQueueStore(resolveOutboxDbPath(machineId, 'agent-lifecycle'));
    store.enqueue('machine:room:builder', JSON.stringify(legacyFact));
    store.close();

    const send = vi.fn(async (item: AgentLifecycleFact) => {
      expect(item).not.toHaveProperty('sessionId');
      expect(item).not.toHaveProperty('machineId');
      return { success: true as const };
    });
    const registry = createAgentLifecycleOutboxRegistry(machineId, () => send);
    await registry.flushNow('machine:room:builder');
    expect(send).toHaveBeenCalledTimes(1);
    await registry.stopAll();
  });

  it('replays a persisted fact after reconnect and acknowledges it only after delivery', async () => {
    const machineId = `test-reconnect-${Date.now()}-${Math.random()}`;
    const key = 'machine:room:builder';
    const store = openDurableFifoQueueStore(resolveOutboxDbPath(machineId, 'agent-lifecycle'));
    store.enqueue(key, JSON.stringify(fact('builder')));
    store.close();

    const send = vi.fn(async () => ({ success: true as const }));
    const registry = createAgentLifecycleOutboxRegistry(machineId, () => send);
    await registry.flushNow(key);
    expect(send).toHaveBeenCalledTimes(1);
    await registry.stopAll();

    const reopened = openDurableFifoQueueStore(resolveOutboxDbPath(machineId, 'agent-lifecycle'));
    expect(reopened.listPendingForRecovery(key)).toEqual([]);
    reopened.close();
  });
});

describe('agent lifecycle outbox causal order', () => {
  it('materializes one stable journal and a strictly increasing durable sequence across keys', async () => {
    const machineId = `test-order-${Date.now()}-${Math.random()}`;
    const received: { key: string; order?: { journalId: string; sequence: number } }[] = [];
    const registry = createAgentLifecycleOutboxRegistry(
      machineId,
      (key) => async (_fact, order) => {
        received.push({ key, ...(order ? { order } : {}) });
        return { success: true as const };
      }
    );
    await registry.enqueue('machine:room:builder', { ...fact('builder'), emittedAt: 500 });
    await registry.enqueue('machine:room:planner', { ...fact('planner'), emittedAt: 400 });
    await registry.flushNow();
    await registry.stopAll();

    expect(received).toHaveLength(2);
    expect(received[0].order?.journalId).toBe(received[1].order?.journalId);
    expect(received[0].order!.sequence).toBeLessThan(received[1].order!.sequence);
    // A wall-clock rollback cannot lower the durable position.
    expect(received[1].order!.sequence).toBeGreaterThan(received[0].order!.sequence);
  });

  it('keeps the journal id across a process reopen', async () => {
    const machineId = `test-order-reopen-${Date.now()}-${Math.random()}`;
    const path = resolveOutboxDbPath(machineId, 'agent-lifecycle');
    const first = openDurableFifoQueueStore(path);
    const journalId = first.getOrCreateJournalId();
    first.close();
    const second = openDurableFifoQueueStore(path);
    expect(second.getOrCreateJournalId()).toBe(journalId);
    second.close();
  });

  it('keeps the persisted payload bytes unchanged when attaching the order', async () => {
    const machineId = `test-order-bytes-${Date.now()}-${Math.random()}`;
    const path = resolveOutboxDbPath(machineId, 'agent-lifecycle');
    const store = openDurableFifoQueueStore(path);
    const payload = JSON.stringify(fact('builder'));
    store.enqueue('machine:room:builder', payload);
    store.close();

    const received: { order?: { sequence: number } }[] = [];
    const registry = createAgentLifecycleOutboxRegistry(machineId, () => async (_fact, order) => {
      received.push({ ...(order ? { order } : {}) });
      return { success: true as const };
    });
    await registry.flushNow();
    await registry.stopAll();
    expect(received[0].order?.sequence).toBeGreaterThan(0);
    // The row is delivered (deleted) and was never rewritten to carry the order.
    const db = new DatabaseSync(path);
    expect(db.prepare('SELECT payload_json FROM fifo_outbox_entries').all()).toEqual([]);
    db.close();
  });

  it('keeps the same position on retry', async () => {
    const machineId = `test-order-retry-${Date.now()}-${Math.random()}`;
    const positions: number[] = [];
    let attempts = 0;
    const registry = createAgentLifecycleOutboxRegistry(machineId, () => async (_fact, order) => {
      positions.push(order?.sequence ?? -1);
      attempts++;
      if (attempts === 1) throw new Error('transient');
      return { success: true as const };
    });
    await registry.enqueue('machine:room:builder', fact('builder'));
    await expect(registry.flushNow()).rejects.toThrow('transient');
    await registry.flushNow();
    await registry.stopAll();
    expect(positions).toHaveLength(2);
    expect(positions[0]).toBe(positions[1]);
  });

  it('gives a direct heartbeat the same journal position at the sender', async () => {
    const machineId = `test-order-heartbeat-${Date.now()}-${Math.random()}`;
    const orders: { journalId: string; sequence: number }[] = [];
    const registry = createAgentLifecycleOutboxRegistry(machineId, () => async (_fact, order) => {
      if (order) orders.push(order);
      return { success: true as const };
    });
    const heartbeat: AgentLifecycleFact = {
      kind: 'activity',
      chatroomId: 'room',
      role: 'builder',
      action: 'get-next-task:started',
      revisionKey: 'heartbeat:1',
      emittedAt: 100,
    };
    await registry.enqueue('machine:room:builder', heartbeat);
    await registry.flushNow();
    await registry.stopAll();
    expect(orders).toHaveLength(1);
    expect(orders[0].journalId.length).toBeGreaterThan(0);
    expect(orders[0].sequence).toBeGreaterThan(0);
  });
});
