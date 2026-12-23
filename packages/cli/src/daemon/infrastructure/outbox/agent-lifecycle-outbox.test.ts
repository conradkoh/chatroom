import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it, vi } from 'vitest';

import { agentLifecycleKey, createAgentLifecycleOutboxRegistry } from './agent-lifecycle-outbox.js';
import { openDurableFifoQueueStore } from './lib/durable-fifo-queue-store.js';
import { resolveOutboxDbPath } from './outbox-db-path.js';
import type { LifecycleOutboxOrder } from './outbox-order.js';
import type { Id } from '../../../api.js';
import type {
  AgentLifecycleFact,
  DecodedAgentLifecycleFact,
} from '../../domain/entities/agent-lifecycle-fact.js';

const snapshotId = 'fixture-snapshot' as Id<'chatroom_agentLastSentLaunchRequests'>;
const workspaceId = 'fixture-workspace' as Id<'chatroom_workspaces'>;

/** A current producer fact: explicit configuration with an exact binding. */
const currentFact = (role: string): AgentLifecycleFact => ({
  kind: 'spawned',
  chatroomId: 'room',
  role,
  pid: 1,
  configuration: {
    agentHarness: 'opencode-sdk',
    model: 'fixture-model',
    workingDir: '/workspace/fixture',
    binding: { snapshotId, requestId: 'fixture-request', workspaceId },
  },
  revisionKey: `${role}:1`,
  emittedAt: 1_000,
});

describe('agentLifecycleKey', () => {
  it('keys a task_read fact by role', () => {
    const fact: AgentLifecycleFact = {
      kind: 'task_read',
      chatroomId: 'room',
      role: 'Builder',
      taskId: 'task-1',
      expectedStatus: 'acknowledged',
      expectedUpdatedAt: 1_000,
      reason: 'turn_progress',
      revisionKey: 'task_read:1',
      emittedAt: 5_000,
    };
    expect(agentLifecycleKey('machine', fact)).toBe('machine:room:builder');
  });
});

const legacySpawnFact = (): DecodedAgentLifecycleFact => ({
  kind: 'spawned',
  chatroomId: 'room',
  role: 'builder',
  pid: 1,
  model: 'legacy-model',
  revisionKey: 'builder:legacy',
  emittedAt: 500,
});

const taskReadFact = (): AgentLifecycleFact => ({
  kind: 'task_read',
  chatroomId: 'room',
  role: 'builder',
  taskId: 'task-1',
  expectedStatus: 'acknowledged',
  expectedUpdatedAt: 10_000,
  reason: 'turn_progress',
  revisionKey:
    'task_read:chatroomId=room:role=builder:taskId=task-1:expectedStatus=acknowledged:expectedUpdatedAt=10000:reason=turn_progress:emittedAt=1000',
  emittedAt: 1_000,
});

describe('agent lifecycle outbox', () => {
  it('replays durable facts after restart without another enqueue or explicit flush', async () => {
    const machineId = `test-auto-replay-${Date.now()}-${Math.random()}`;
    const key = 'machine:room:builder';
    const delivered: { fact: DecodedAgentLifecycleFact; order?: LifecycleOutboxOrder }[] = [];
    const send = vi.fn((fact: DecodedAgentLifecycleFact, order?: LifecycleOutboxOrder) => {
      delivered.push({ fact, ...(order === undefined ? {} : { order }) });
      return new Promise<{ success: true }>(() => {});
    });
    const registry = createAgentLifecycleOutboxRegistry(machineId, () => send);
    await expect(registry.enqueue(key, currentFact('builder'))).resolves.toEqual({ success: true });
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    const first = delivered[0];
    await registry.stopAll();

    const recoveredSend = vi.fn(
      async (fact: DecodedAgentLifecycleFact, order?: LifecycleOutboxOrder) => {
        delivered.push({ fact, ...(order === undefined ? {} : { order }) });
        return { success: true as const };
      }
    );
    const recovered = createAgentLifecycleOutboxRegistry(machineId, () => recoveredSend);
    await vi.waitFor(() => expect(recoveredSend).toHaveBeenCalledOnce());
    await recovered.stopAll();

    // The durable replay preserves the exact nested binding, revision, journal and sequence.
    const replayed = delivered[1];
    expect(replayed.fact).toEqual(first.fact);
    expect(replayed.fact).toMatchObject({
      kind: 'spawned',
      revisionKey: 'builder:1',
      configuration: {
        binding: { snapshotId, requestId: 'fixture-request', workspaceId },
      },
    });
    expect(replayed.order).toEqual(first.order);
    const store = openDurableFifoQueueStore(resolveOutboxDbPath(machineId, 'agent-lifecycle'));
    expect(store.listPendingForRecovery(key)).toEqual([]);
    store.close();
  });

  it.each([
    { kind: 'obsolete' },
    { ...currentFact('builder'), pid: 'not-a-number' },
    { ...currentFact('builder'), obsoleteField: 'old-schema' },
    { ...currentFact('builder'), configuration: { agentHarness: 'opencode-sdk' } },
  ])(
    'quarantines an unsupported persisted schema and delivers its successor: %j',
    async (invalid) => {
      const machineId = `test-invalid-${Date.now()}-${Math.random()}`;
      const path = resolveOutboxDbPath(machineId, 'agent-lifecycle');
      const key = 'machine:room:builder';
      const successor = currentFact('builder');
      const store = openDurableFifoQueueStore(path);
      store.enqueue(key, JSON.stringify(invalid));
      store.enqueue(key, JSON.stringify(successor));
      store.close();
      const received: { fact: DecodedAgentLifecycleFact; order?: LifecycleOutboxOrder }[] = [];
      const send = vi.fn(async (fact: DecodedAgentLifecycleFact, order?: LifecycleOutboxOrder) => {
        received.push({ fact, ...(order === undefined ? {} : { order }) });
        return { success: true as const };
      });
      const registry = createAgentLifecycleOutboxRegistry(machineId, () => send, {
        logger: { error: vi.fn() },
      });
      await registry.flushNow();
      expect(send).toHaveBeenCalledOnce();
      // The successor is delivered exactly, at a positive causal position.
      expect(received[0].fact).toEqual(successor);
      expect(received[0].order?.journalId.length).toBeGreaterThan(0);
      expect(received[0].order?.sequence).toBeGreaterThan(0);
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
      registry.enqueue('machine:room:builder', currentFact('builder')),
      registry.enqueue('machine:room:planner', currentFact('planner')),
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
    const result = registry.enqueue('machine:room:builder', currentFact('builder'));
    await expect(result).resolves.toEqual({ success: true });
    await vi.runOnlyPendingTimersAsync();
    expect(attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(attempts).toBe(2);
    await registry.stopAll();
    vi.useRealTimers();
  });

  it('replays a persisted task_read row and marks a skipped result done', async () => {
    const machineId = `test-task-read-replay-${Date.now()}-${Math.random()}`;
    const key = 'machine:room:builder';
    const path = resolveOutboxDbPath(machineId, 'agent-lifecycle');
    const fact = taskReadFact();
    const store = openDurableFifoQueueStore(path);
    const journalId = store.getOrCreateJournalId();
    const sequence = store.enqueue(key, JSON.stringify(fact));
    store.close();

    const received: { fact: DecodedAgentLifecycleFact; order?: LifecycleOutboxOrder }[] = [];
    const send = vi.fn(
      async (delivered: DecodedAgentLifecycleFact, order?: LifecycleOutboxOrder) => {
        received.push({ fact: delivered, ...(order === undefined ? {} : { order }) });
        return { success: true as const, skipped: true };
      }
    );
    const registry = createAgentLifecycleOutboxRegistry(machineId, () => send, {
      logger: { error: vi.fn() },
    });
    await registry.flushNow(key);
    await registry.flushNow(key);
    await registry.stopAll();

    expect(send).toHaveBeenCalledTimes(1);
    expect(received).toEqual([{ fact, order: { journalId, sequence } }]);
    const reopened = openDurableFifoQueueStore(path);
    expect(reopened.listPendingForRecovery(key)).toEqual([]);
    reopened.close();
  });

  it('retries a shutdown fact rejected until the stream cursor acknowledges', async () => {
    vi.useFakeTimers();
    try {
      const machineId = `test-shutdown-ack-${Date.now()}-${Math.random()}`;
      const fact: AgentLifecycleFact = {
        kind: 'chatroom_shutdown_complete',
        chatroomId: 'room',
        commandId: 'cmd-1',
        revisionKey: 'shutdown:cmd-1',
        emittedAt: 1_000,
        stopProof: 'verified-targets',
      };
      const key = agentLifecycleKey(machineId, fact);
      let attempts = 0;
      const send = vi.fn(async () => {
        attempts++;
        return attempts === 1
          ? { success: true as const, skipped: true, rejectionReason: 'command_not_claimed' }
          : { success: true as const };
      });
      const registry = createAgentLifecycleOutboxRegistry(machineId, () => send);

      await registry.enqueue(key, fact);
      await vi.runOnlyPendingTimersAsync();
      expect(attempts).toBe(1);
      const pending = openDurableFifoQueueStore(resolveOutboxDbPath(machineId, 'agent-lifecycle'));
      expect(pending.listPendingForRecovery(key)).toHaveLength(1);
      pending.close();

      await vi.advanceTimersByTimeAsync(500);
      expect(attempts).toBe(2);
      const delivered = openDurableFifoQueueStore(
        resolveOutboxDbPath(machineId, 'agent-lifecycle')
      );
      expect(delivered.listPendingForRecovery(key)).toEqual([]);
      delivered.close();
      await registry.stopAll();
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks a shutdown fact skipped for a permanent reason done', async () => {
    const machineId = `test-shutdown-stale-${Date.now()}-${Math.random()}`;
    const fact: AgentLifecycleFact = {
      kind: 'chatroom_shutdown_complete',
      chatroomId: 'room',
      commandId: 'cmd-2',
      revisionKey: 'shutdown:cmd-2',
      emittedAt: 1_000,
      stopProof: 'verified-targets',
    };
    const key = agentLifecycleKey(machineId, fact);
    const send = vi.fn(async () => ({
      success: true as const,
      skipped: true,
      rejectionReason: 'stale_order',
    }));
    const registry = createAgentLifecycleOutboxRegistry(machineId, () => send);

    await registry.enqueue(key, fact);
    await registry.flushNow(key);
    await registry.flushNow(key);
    await registry.stopAll();

    expect(send).toHaveBeenCalledTimes(1);
    const reopened = openDurableFifoQueueStore(resolveOutboxDbPath(machineId, 'agent-lifecycle'));
    expect(reopened.listPendingForRecovery(key)).toEqual([]);
    reopened.close();
  });

  it('retries a transient send failure for task_read and keeps the row pending', async () => {
    vi.useFakeTimers();
    try {
      const machineId = `test-task-read-retry-${Date.now()}-${Math.random()}`;
      const key = 'machine:room:builder';
      const path = resolveOutboxDbPath(machineId, 'agent-lifecycle');
      const store = openDurableFifoQueueStore(path);
      store.enqueue(key, JSON.stringify(taskReadFact()));
      store.close();

      let attempts = 0;
      const send = vi.fn(async () => {
        attempts++;
        if (attempts === 1) throw new Error('temporary');
        return { success: true as const };
      });
      const registry = createAgentLifecycleOutboxRegistry(machineId, () => send, {
        logger: { error: vi.fn() },
      });
      await vi.runOnlyPendingTimersAsync();
      expect(attempts).toBe(1);

      const pending = openDurableFifoQueueStore(path);
      expect(pending.listPendingForRecovery(key)).toHaveLength(1);
      pending.close();

      await vi.advanceTimersByTimeAsync(500);
      expect(attempts).toBe(2);

      const delivered = openDurableFifoQueueStore(path);
      expect(delivered.listPendingForRecovery(key)).toEqual([]);
      delivered.close();
      await registry.stopAll();
    } finally {
      vi.useRealTimers();
    }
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

    const send = vi.fn(async (item: DecodedAgentLifecycleFact) => {
      expect(item).not.toHaveProperty('sessionId');
      expect(item).not.toHaveProperty('machineId');
      return { success: true as const };
    });
    const registry = createAgentLifecycleOutboxRegistry(machineId, () => send);
    await registry.flushNow('machine:room:builder');
    expect(send).toHaveBeenCalledTimes(1);
    await registry.stopAll();
  });

  it('replays a persisted legacy spawn with its original top-level model and order', async () => {
    const machineId = `test-legacy-spawn-${Date.now()}-${Math.random()}`;
    const key = 'machine:room:builder';
    const path = resolveOutboxDbPath(machineId, 'agent-lifecycle');
    const legacy = legacySpawnFact();
    const store = openDurableFifoQueueStore(path);
    const journalId = store.getOrCreateJournalId();
    const sequence = store.enqueue(key, JSON.stringify(legacy));
    store.close();

    const received: { fact: DecodedAgentLifecycleFact; order?: LifecycleOutboxOrder }[] = [];
    const registry = createAgentLifecycleOutboxRegistry(machineId, () => async (fact, order) => {
      received.push({ fact, ...(order === undefined ? {} : { order }) });
      return { success: true as const };
    });
    await registry.flushNow();
    await registry.stopAll();

    expect(received).toEqual([{ fact: legacy, order: { journalId, sequence } }]);
  });

  it('rejects a configuration-less producer fact at both public enqueue methods', async () => {
    const machineId = `test-configless-${Date.now()}-${Math.random()}`;
    const key = 'machine:room:builder';
    const send = vi.fn(async () => ({ success: true as const }));
    const registry = createAgentLifecycleOutboxRegistry(machineId, () => send);
    const configurationless = {
      kind: 'spawned' as const,
      chatroomId: 'room',
      role: 'builder',
      pid: 9,
      model: 'legacy-model',
      revisionKey: 'builder:legacy',
      emittedAt: 500,
    };

    // @ts-expect-error current producer facts require configuration
    await expect(registry.enqueue(key, configurationless)).rejects.toThrow();
    // @ts-expect-error current producer facts require configuration
    await expect(registry.enqueueAndWait(key, configurationless)).rejects.toThrow();

    expect(send).not.toHaveBeenCalled();
    const store = openDurableFifoQueueStore(resolveOutboxDbPath(machineId, 'agent-lifecycle'));
    expect(store.listPendingForRecovery(key)).toEqual([]);
    store.close();
    await registry.stopAll();
  });

  it('replays a persisted fact after reconnect and acknowledges it only after delivery', async () => {
    const machineId = `test-reconnect-${Date.now()}-${Math.random()}`;
    const key = 'machine:room:builder';
    const store = openDurableFifoQueueStore(resolveOutboxDbPath(machineId, 'agent-lifecycle'));
    store.enqueue(key, JSON.stringify(currentFact('builder')));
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
    await registry.enqueue('machine:room:builder', {
      ...currentFact('builder'),
      emittedAt: 500,
    });
    await registry.enqueue('machine:room:planner', {
      ...currentFact('planner'),
      emittedAt: 400,
    });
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
    const payload = JSON.stringify(currentFact('builder'));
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
    await registry.enqueue('machine:room:builder', currentFact('builder'));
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
