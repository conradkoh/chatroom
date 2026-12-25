import { describe, expect, test, vi } from 'vitest';

import { classifyMachineActionScope } from './machine-action-scope-policy.js';
import {
  createMachineActionStream,
  type MachineActionApplier,
  type MachineActionStreamGateway,
} from './machine-action-stream.js';
import {
  createScopedActionDispatcher,
  type ActionQueueKey,
  type ActionQueueStore,
} from './scoped-action-dispatcher.js';
import type {
  AgentCommandStreamEntry,
  AgentConfigStreamEntry,
  MachineActionStreamEntry,
  TaskChangeStreamEntry,
} from '../../domain/entities/machine-action-stream.js';

function configEntry(
  seq: number,
  chatroomId = 'room-a',
  role = 'builder',
  workingDir = '/repo/a'
): AgentConfigStreamEntry {
  return {
    seq,
    kind: 'agent_config',
    event: {
      eventId: `event-${seq}`,
      seq,
      _creationTime: seq,
      machineId: 'machine-1',
      chatroomId,
      role,
      agentType: 'remote',
      agentHarness: 'pi-sdk',
      model: 'model-a',
      workingDir,
    },
  };
}

function startCommand(
  seq: number,
  chatroomId = 'room-a',
  role = 'builder',
  workingDir = '/repo/a',
  reason = 'user.start'
): AgentCommandStreamEntry {
  return {
    seq,
    kind: 'agent_command',
    commandId: `start-${seq}`,
    deadline: 120_000,
    timestamp: 1_000,
    command: {
      type: 'agent.requestStart',
      requestId: `request-${seq}`,
      chatroomId,
      role,
      agentHarness: 'pi-sdk',
      model: 'model-a',
      workingDir,
      reason,
      wantResume: false,
    },
  };
}

function taskChange(seq: number, chatroomId = 'room-a'): TaskChangeStreamEntry {
  return {
    seq,
    kind: 'task_change',
    chatroomId,
    taskId: `task-${seq}`,
    role: 'builder',
    op: 'upsert',
    origin: 'ingress',
    task: {
      taskId: `task-${seq}`,
      chatroomId,
      status: 'pending',
      assignedTo: 'builder',
      updatedAt: 2_000,
      createdAt: 1_000,
      agentConfig: { role: 'builder', machineId: 'machine-1' },
    },
  };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function createMemoryStore(): ActionQueueStore {
  const records = new Map<string, { scopeKey: string; state: unknown }>();
  const keyOf = (key: ActionQueueKey) => `${key.inboxType}:${key.scopeKey}`;
  return {
    get: <TState = unknown>(key: ActionQueueKey) => {
      const record = records.get(keyOf(key));
      return record === undefined ? null : { state: record.state as TState };
    },
    save: <TState>(key: ActionQueueKey, state: TState) => {
      records.set(keyOf(key), { scopeKey: key.scopeKey, state });
    },
    query: <TState = unknown>(options: { inboxType: string }) =>
      [...records.entries()]
        .filter(([key]) => key.startsWith(`${options.inboxType}:`))
        .map(([, record]) => ({ scopeKey: record.scopeKey, state: record.state as TState })),
  };
}

interface StreamRecord {
  readonly acks: number[];
  readonly gateway: MachineActionStreamGateway<MachineActionStreamEntry>;
}

function createStreamGateway(entries: MachineActionStreamEntry[]): StreamRecord {
  let acknowledgedSeq = 0;
  const acks: number[] = [];
  const sorted = [...entries].sort((left, right) => left.seq - right.seq);
  const headSeq = sorted.at(-1)?.seq ?? 0;
  const gateway: MachineActionStreamGateway<MachineActionStreamEntry> = {
    getHead: async () => ({ streamId: 'stream-1', seq: headSeq, acknowledgedSeq }),
    listAfterSeq: async (afterSeq, limit) => {
      const remaining = sorted.filter((entry) => entry.seq > afterSeq);
      return {
        streamId: 'stream-1',
        entries: remaining.slice(0, limit),
        hasMore: remaining.length > limit,
      };
    },
    acknowledge: async (streamId, appliedSeq) => {
      if (streamId === 'stream-1') {
        acknowledgedSeq = Math.max(acknowledgedSeq, appliedSeq);
      }
      acks.push(appliedSeq);
      return { streamId: 'stream-1', acknowledgedSeq };
    },
  };
  return { acks, gateway };
}

function createRecordingApplier(
  handler: (entry: MachineActionStreamEntry) => Promise<void> | void
): MachineActionApplier<MachineActionStreamEntry> & { readonly applied: number[] } {
  const applied: number[] = [];
  return {
    applied,
    reset: async () => undefined,
    apply: async (entry) => {
      applied.push(entry.seq);
      await handler(entry);
    },
  };
}

describe('machine action scope policy', () => {
  test('routes chatroom config, commands, and task changes to chatroom scopes', () => {
    expect(classifyMachineActionScope(configEntry(1, 'room-a', 'Builder', '/repo/a/'))).toEqual({
      scopeKey: 'chatroom:room-a',
      laneKey: 'slot:room-a:builder:/repo/a',
    });
    expect(classifyMachineActionScope(startCommand(2, 'room-a', 'Builder', '/repo/a/'))).toEqual({
      scopeKey: 'chatroom:room-a',
      laneKey: 'slot:room-a:builder:/repo/a',
    });
    expect(classifyMachineActionScope(taskChange(3, 'room-b'))).toEqual({
      scopeKey: 'chatroom:room-b',
    });
    expect(
      classifyMachineActionScope(startCommand(4, 'room-a', 'builder', '/repo/a', 'user.restart'))
    ).toEqual({
      scopeKey: 'chatroom:room-a',
    });
  });

  test('falls back to workspace and machine scopes for non-chatroom entries', () => {
    expect(
      classifyMachineActionScope({
        seq: 5,
        kind: 'agent_command',
        commandId: 'cmd-5',
        deadline: 1,
        timestamp: 1,
        command: { type: 'daemon.gitRefresh', workingDir: '/repo/a/' },
      } as unknown as MachineActionStreamEntry)
    ).toEqual({ scopeKey: 'workspace:/repo/a' });
    expect(
      classifyMachineActionScope({
        seq: 6,
        kind: 'agent_command',
        commandId: 'cmd-6',
        deadline: 1,
        timestamp: 1,
        command: { type: 'daemon.ping' },
      } as unknown as MachineActionStreamEntry)
    ).toEqual({ scopeKey: 'machine' });
  });
});

describe('createScopedActionDispatcher', () => {
  test('stream acknowledges persisted entries before handlers finish', async () => {
    const gate = deferred();
    const applied: number[] = [];
    const store = createMemoryStore();
    const execute = createRecordingApplier(async (entry) => {
      applied.push(entry.seq);
      await gate.promise;
    });
    const dispatcher = createScopedActionDispatcher({
      machineId: 'machine-1',
      store,
      execute,
      classify: classifyMachineActionScope,
    });
    const entries = [startCommand(1), startCommand(2, 'room-b')];
    const harness = createStreamGateway(entries);
    const stream = createMachineActionStream({
      machineId: 'machine-1',
      gateway: harness.gateway,
      store: {
        get: () => null,
        save: () => undefined,
      },
      applier: dispatcher.applier,
    });

    dispatcher.start();
    await stream.start();

    expect(harness.acks).toEqual([2]);
    await vi.waitFor(() => expect(applied).toEqual([1, 2]));
    expect(dispatcher.debugState().pendingCount).toBe(2);

    gate.resolve();
    await vi.waitFor(() =>
      expect(dispatcher.debugState()).toMatchObject({ pendingCount: 0, deadLetterCount: 0 })
    );
    stream.stop();
    dispatcher.stop();
  });

  test('a blocked chatroom does not block another chatroom', async () => {
    const roomAGate = deferred();
    const store = createMemoryStore();
    const applied: number[] = [];
    const execute = createRecordingApplier(async (entry) => {
      applied.push(entry.seq);
      if (entry.seq === 1) await roomAGate.promise;
    });
    const dispatcher = createScopedActionDispatcher({
      machineId: 'machine-1',
      store,
      execute,
      classify: classifyMachineActionScope,
    });

    dispatcher.start();
    await dispatcher.applier.apply(startCommand(1, 'room-a'));
    await dispatcher.applier.apply(startCommand(2, 'room-b'));

    await vi.waitFor(() => expect(applied).toEqual([1, 2]));
    expect(dispatcher.debugState().pendingCount).toBe(1);

    roomAGate.resolve();
    await vi.waitFor(() => expect(dispatcher.debugState()).toMatchObject({ pendingCount: 0 }));
    dispatcher.stop();
  });

  test('runs slot lanes concurrently while barriers and same-slot entries wait', async () => {
    const gates = new Map<number, ReturnType<typeof deferred>>();
    const gateFor = (seq: number) => {
      const gate = deferred();
      gates.set(seq, gate);
      return gate;
    };
    const applied: number[] = [];
    const store = createMemoryStore();
    const execute = createRecordingApplier(async (entry) => {
      applied.push(entry.seq);
      const gate = gates.get(entry.seq);
      if (gate) await gate.promise;
    });
    const dispatcher = createScopedActionDispatcher({
      machineId: 'machine-1',
      store,
      execute,
      classify: classifyMachineActionScope,
    });

    const builderGate = gateFor(1);
    const builderSecondGate = gateFor(2);
    const reviewerGate = gateFor(3);
    dispatcher.start();
    await dispatcher.applier.apply(startCommand(1, 'room-a', 'builder'));
    await dispatcher.applier.apply(startCommand(2, 'room-a', 'builder'));
    await dispatcher.applier.apply(startCommand(3, 'room-a', 'reviewer'));
    await dispatcher.applier.apply(taskChange(4, 'room-a'));
    await dispatcher.applier.apply(startCommand(5, 'room-a', 'researcher'));

    // Distinct slots run together; the same slot stays serial; the room barrier waits.
    await vi.waitFor(() => expect(applied).toEqual([1, 3]));
    expect(applied).not.toContain(2);
    expect(applied).not.toContain(4);
    expect(applied).not.toContain(5);

    builderGate.resolve();
    await vi.waitFor(() => expect(applied).toEqual([1, 3, 2]));
    expect(applied).not.toContain(4);

    builderSecondGate.resolve();
    await vi.waitFor(() => expect(applied).toEqual([1, 3, 2]));
    expect(applied).not.toContain(4);
    expect(applied).not.toContain(5);

    reviewerGate.resolve();
    await vi.waitFor(() => expect(applied).toEqual([1, 3, 2, 4, 5]));
    await vi.waitFor(() => expect(dispatcher.debugState().pendingCount).toBe(0));
    dispatcher.stop();
  });

  test('retries a failing entry, dead-letters it after max attempts, and continues the scope', async () => {
    const applied: number[] = [];
    const store = createMemoryStore();
    const execute = createRecordingApplier((entry) => {
      applied.push(entry.seq);
      if (entry.seq === 1) throw new Error('boom');
    });
    const dispatcher = createScopedActionDispatcher({
      machineId: 'machine-1',
      store,
      execute,
      classify: classifyMachineActionScope,
      maxAttempts: 2,
      retryDelayMs: () => 1,
      handlerTimeoutMs: 100,
    });

    dispatcher.start();
    await dispatcher.applier.apply(startCommand(1, 'room-a', 'builder'));
    await dispatcher.applier.apply(taskChange(2, 'room-a'));

    await vi.waitFor(() => expect(applied).toEqual([1, 1, 2]));
    await vi.waitFor(() =>
      expect(dispatcher.debugState()).toMatchObject({
        pendingCount: 0,
        deadLetterCount: 1,
      })
    );
    dispatcher.stop();
  });

  test('times out a hung handler and dead-letters it without holding the scope', async () => {
    const applied: number[] = [];
    const store = createMemoryStore();
    const execute = createRecordingApplier(async (entry) => {
      applied.push(entry.seq);
      if (entry.seq === 1) await new Promise<void>(() => undefined);
    });
    const dispatcher = createScopedActionDispatcher({
      machineId: 'machine-1',
      store,
      execute,
      classify: classifyMachineActionScope,
      maxAttempts: 1,
      retryDelayMs: () => 1,
      handlerTimeoutMs: 10,
    });

    dispatcher.start();
    await dispatcher.applier.apply(startCommand(1, 'room-a', 'builder'));
    await dispatcher.applier.apply(taskChange(2, 'room-a'));

    await vi.waitFor(() => expect(applied).toContain(2), { timeout: 1_000 });
    await vi.waitFor(() =>
      expect(dispatcher.debugState()).toMatchObject({
        pendingCount: 0,
        deadLetterCount: 1,
      })
    );
    dispatcher.stop();
  });

  test('resumes persisted scopes on start and skips an already accepted replay', async () => {
    const store = createMemoryStore();
    const first = createScopedActionDispatcher({
      machineId: 'machine-1',
      store,
      execute: createRecordingApplier(() => undefined),
      classify: classifyMachineActionScope,
    });
    await first.applier.apply(startCommand(1, 'room-a'));
    await first.applier.apply(taskChange(2, 'room-a'));

    const applied: number[] = [];
    const restarted = createScopedActionDispatcher({
      machineId: 'machine-1',
      store,
      execute: createRecordingApplier((entry) => {
        applied.push(entry.seq);
      }),
      classify: classifyMachineActionScope,
    });
    restarted.start();
    await vi.waitFor(() => expect(applied).toEqual([1, 2]));
    await vi.waitFor(() => expect(restarted.debugState()).toMatchObject({ pendingCount: 0 }));

    // A replay of an already accepted seq is a no-op.
    await restarted.applier.apply(taskChange(2, 'room-a'));
    await tick();
    expect(applied).toEqual([1, 2]);
    restarted.stop();
  });

  test('projects the entry synchronously during ingest instead of queueing it', async () => {
    const projected: number[] = [];
    const applied: number[] = [];
    const store = createMemoryStore();
    const dispatcher = createScopedActionDispatcher({
      machineId: 'machine-1',
      store,
      execute: createRecordingApplier((entry) => {
        applied.push(entry.seq);
      }),
      classify: classifyMachineActionScope,
      project: (entry) => {
        if (entry.kind !== 'agent_config') return false;
        projected.push(entry.seq);
        return true;
      },
    });

    dispatcher.start();
    await dispatcher.applier.apply(configEntry(1));
    await dispatcher.applier.apply(startCommand(2));

    await vi.waitFor(() => expect(applied).toEqual([2]));
    expect(projected).toEqual([1]);
    expect(dispatcher.debugState()).toMatchObject({
      lastAcceptedSeq: 2,
      pendingCount: 0,
    });
    dispatcher.stop();
  });
});
