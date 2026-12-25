/**
 * Stream command dispatch through the composite machine action applier.
 *
 * A fake gateway supplies the shared `seq` stream. The command applier is the
 * seam that observes dispatch order, handler completion, duplicates, and gaps.
 */
import { describe, expect, test, vi } from 'vitest';

import { createMachineActionStreamApplier } from './apply-machine-action-stream-entry.js';
import { createMachineActionStream } from './sync-machine-action-stream.js';
import { createNodeMachineActionRuntime } from '../../infrastructure/runtime/node-machine-action-runtime.js';
import type {
  MachineActionStreamGateway,
  MachineSyncCursorStore,
} from '../entities/machine-action-stream-ports.js';
import type {
  AgentCommandStreamEntry,
  AgentConfigStreamEntry,
  MachineActionStreamEntry,
  MachineSyncCursor,
  TaskChangeStreamEntry,
} from '../entities/machine-action-stream.js';

function configEntry(seq: number): AgentConfigStreamEntry {
  return {
    seq,
    kind: 'agent_config',
    event: {
      eventId: `event-${seq}`,
      seq,
      _creationTime: seq,
      machineId: 'machine-1',
      chatroomId: 'room-1',
      role: 'builder',
      agentType: 'remote',
      agentHarness: 'opencode-sdk',
      model: 'model-a',
      workingDir: '/repo/a',
    },
  };
}

function startCommand(seq: number): AgentCommandStreamEntry {
  return {
    seq,
    kind: 'agent_command',
    commandId: `start-${seq}`,
    deadline: 10_000,
    timestamp: 1_000,
    command: {
      type: 'agent.requestStart',
      requestId: `request-${seq}`,
      chatroomId: 'room-1',
      role: 'builder',
      agentHarness: 'opencode-sdk',
      model: 'model-a',
      workingDir: '/repo/a',
      reason: 'user.start',
      wantResume: false,
    },
  };
}

function restartCommand(seq: number): AgentCommandStreamEntry {
  return {
    seq,
    kind: 'agent_command',
    commandId: `restart-${seq}`,
    deadline: 10_000,
    timestamp: 1_000,
    command: {
      type: 'agent.restart',
      requestId: `request-${seq}`,
      chatroomId: 'room-1',
      role: 'builder',
      agentHarness: 'opencode-sdk',
      model: 'model-a',
      workingDir: '/repo/a',
      correlationId: `correlation-${seq}`,
      wantResume: false,
    },
  };
}

function taskChange(
  seq: number,
  origin: TaskChangeStreamEntry['origin'] = 'ingress'
): TaskChangeStreamEntry {
  return {
    seq,
    kind: 'task_change',
    chatroomId: 'room-1',
    taskId: 'task-1',
    role: 'builder',
    op: 'upsert',
    origin,
    task: {
      taskId: 'task-1',
      chatroomId: 'room-1',
      status: 'pending',
      assignedTo: 'builder',
      updatedAt: 2_000,
      createdAt: 1_000,
      agentConfig: { role: 'builder', machineId: 'machine-1' },
    },
  };
}

function stopCommand(seq: number, marked = false): AgentCommandStreamEntry {
  return {
    seq,
    kind: 'agent_command',
    commandId: `stop-${seq}`,
    deadline: 10_000,
    timestamp: 1_000,
    ...(marked ? { teamSwitchChatroomId: 'room-1' } : {}),
    command: { type: 'agent.stop', chatroomId: 'room-1' },
  };
}

function startCommandFor(
  seq: number,
  role: string,
  reason: string,
  teamSwitchChatroomId?: string
): AgentCommandStreamEntry {
  return {
    seq,
    kind: 'agent_command',
    commandId: `start-${seq}`,
    deadline: 10_000,
    timestamp: 1_000,
    ...(teamSwitchChatroomId === undefined ? {} : { teamSwitchChatroomId }),
    command: {
      type: 'agent.requestStart',
      requestId: `request-${seq}`,
      chatroomId: 'room-1',
      role,
      agentHarness: 'opencode-sdk',
      model: 'model-a',
      workingDir: '/repo/a',
      reason,
      wantResume: false,
    },
  };
}

function otherCommand(
  seq: number,
  command: AgentCommandStreamEntry['command']
): AgentCommandStreamEntry {
  return {
    seq,
    kind: 'agent_command',
    commandId: `command-${seq}`,
    deadline: 10_000,
    timestamp: 1_000,
    command,
  };
}

/** In-memory gateway over one stream incarnation. */
function createGateway(entries: MachineActionStreamEntry[]) {
  let acknowledgedSeq = 0;
  const head = {
    streamId: 'stream-1',
    seq: entries.reduce((max, entry) => Math.max(max, entry.seq), 0),
  };
  const gateway: MachineActionStreamGateway<MachineActionStreamEntry> = {
    getHead: async () => ({ ...head, acknowledgedSeq }),
    listAfterSeq: async (afterSeq, limit) => {
      const rest = entries.filter((entry) => entry.seq > afterSeq).sort((a, b) => a.seq - b.seq);
      return {
        streamId: head.streamId,
        entries: rest.slice(0, limit),
        hasMore: rest.length > limit,
      };
    },
    acknowledge: async (streamId, appliedSeq) => {
      if (streamId === head.streamId) acknowledgedSeq = Math.max(acknowledgedSeq, appliedSeq);
      return { streamId: head.streamId, acknowledgedSeq };
    },
  };
  return { gateway, acknowledged: () => acknowledgedSeq };
}

/** In-memory cursor store that records every persisted position. */
function createStore() {
  let cursor: MachineSyncCursor | undefined;
  const saved: number[] = [];
  const store: MachineSyncCursorStore = {
    get: () => (cursor === undefined ? null : { state: cursor }),
    save: (_key, state) => {
      cursor = state;
      saved.push(state.appliedSeq);
    },
  };
  return { store, saved };
}

function createAppliers(ops: string[]) {
  const config = {
    reset: () => {
      ops.push('config:reset');
    },
    apply: async (entry: AgentConfigStreamEntry) => {
      ops.push(`config:${entry.seq}`);
    },
    updateSyncPosition: () => undefined,
  };
  const task = {
    reset: () => undefined,
    apply: async (entry: MachineActionStreamEntry & { kind: 'task_change' }) => {
      ops.push(`task:${entry.seq}:${entry.op}`);
    },
  };
  return { config, task };
}

describe('machine action stream command dispatch', () => {
  test('dispatches start, restart, and stop in shared seq order across kinds', async () => {
    const ops: string[] = [];
    const entries: MachineActionStreamEntry[] = [
      configEntry(1),
      startCommand(2),
      configEntry(3),
      restartCommand(4),
      stopCommand(5),
    ];
    const harness = createGateway(entries);
    const memory = createStore();
    const { config, task } = createAppliers(ops);
    const stream = createMachineActionStream({
      machineId: 'machine-1',
      runtime: createNodeMachineActionRuntime(),
      gateway: harness.gateway,
      store: memory.store,
      applier: createMachineActionStreamApplier({
        config,
        task,
        command: {
          reset: () => undefined,
          apply: async (entry) => {
            ops.push(`command:${entry.command.type}:${entry.seq}`);
          },
        },
      }),
    });

    await stream.start();

    expect(ops).toEqual([
      'config:reset',
      'config:1',
      'command:agent.requestStart:2',
      'config:3',
      'command:agent.restart:4',
      'command:agent.stop:5',
    ]);
    expect(memory.saved).toEqual([0, 1, 2, 3, 4, 5]);
    expect(harness.acknowledged()).toBe(5);
    expect(stream.appliedSeq()).toBe(5);
  });

  test('waits for a running command handler before the cursor advances', async () => {
    const ops: string[] = [];
    const entries: MachineActionStreamEntry[] = [startCommand(1), restartCommand(2)];
    const harness = createGateway(entries);
    const memory = createStore();
    const { config, task } = createAppliers(ops);
    let releaseStart!: () => void;
    const startGate = new Promise<void>((resolve) => {
      releaseStart = resolve;
    });
    let startedStart!: () => void;
    const startRunning = new Promise<void>((resolve) => {
      startedStart = resolve;
    });
    const stream = createMachineActionStream({
      machineId: 'machine-1',
      runtime: createNodeMachineActionRuntime(),
      gateway: harness.gateway,
      store: memory.store,
      applier: createMachineActionStreamApplier({
        config,
        task,
        command: {
          reset: () => undefined,
          apply: async (entry) => {
            ops.push(`command:${entry.seq}`);
            if (entry.seq === 1) {
              startedStart();
              await startGate;
            }
          },
        },
      }),
    });

    const running = stream.start();
    await startRunning;
    // The cursor stays at zero while the start handler is still running.
    expect(stream.appliedSeq()).toBe(0);
    expect(harness.acknowledged()).toBe(0);
    expect(ops).toEqual(['config:reset', 'command:1']);

    releaseStart();
    await running;
    expect(stream.appliedSeq()).toBe(2);
    expect(harness.acknowledged()).toBe(2);
    expect(ops).toEqual(['config:reset', 'command:1', 'command:2']);
  });

  test('a gap waits and never dispatches a later command out of order', async () => {
    const ops: string[] = [];
    const harness = createGateway([configEntry(1), startCommand(3)]);
    const memory = createStore();
    const { config, task } = createAppliers(ops);
    const stream = createMachineActionStream({
      machineId: 'machine-1',
      runtime: createNodeMachineActionRuntime(),
      gateway: harness.gateway,
      store: memory.store,
      applier: createMachineActionStreamApplier({
        config,
        task,
        command: {
          reset: () => undefined,
          apply: async (entry) => {
            ops.push(`command:${entry.seq}`);
          },
        },
      }),
    });

    await stream.start();

    expect(ops).toEqual(['config:reset', 'config:1']);
    expect(stream.appliedSeq()).toBe(1);
    expect(harness.acknowledged()).toBe(1);
  });

  test('a failed command dispatch holds its entry and retries before the later configuration entry applies', async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const ops: string[] = [];
      const entries: MachineActionStreamEntry[] = [startCommand(1), configEntry(2)];
      const harness = createGateway(entries);
      const memory = createStore();
      const { config, task } = createAppliers(ops);
      let commandAttempts = 0;
      const stream = createMachineActionStream({
        machineId: 'machine-1',
        runtime: createNodeMachineActionRuntime(),
        gateway: harness.gateway,
        store: memory.store,
        applier: createMachineActionStreamApplier({
          config,
          task,
          command: {
            reset: () => undefined,
            apply: async (entry) => {
              commandAttempts += 1;
              if (commandAttempts === 1) {
                throw new Error('command received before task inbox started');
              }
              ops.push(`command:${entry.command.type}:${entry.seq}`);
            },
          },
        }),
      });

      await stream.start();

      expect(commandAttempts).toBe(1);
      expect(ops).toEqual(['config:reset']);
      expect(stream.appliedSeq()).toBe(0);
      expect(memory.saved).toEqual([0]);
      expect(harness.acknowledged()).toBe(0);

      await vi.advanceTimersByTimeAsync(1_000);

      expect(commandAttempts).toBe(2);
      expect(ops).toEqual(['config:reset', 'command:agent.requestStart:1', 'config:2']);
      expect(memory.saved).toEqual([0, 1, 2]);
      expect(harness.acknowledged()).toBe(2);
      expect(stream.appliedSeq()).toBe(2);
      stream.stop();
    } finally {
      errorSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  test('resets every kind applier, including the task applier', async () => {
    const ops: string[] = [];
    const applier = createMachineActionStreamApplier({
      config: {
        reset: () => {
          ops.push('config');
        },
        apply: async () => undefined,
        updateSyncPosition: () => undefined,
      },
      command: {
        reset: () => {
          ops.push('command');
        },
        apply: async () => undefined,
      },
      task: {
        reset: () => {
          ops.push('task');
        },
        apply: async () => undefined,
      },
    });

    await applier.reset();

    expect(ops).toEqual(['config', 'command', 'task']);
  });

  test('routes task changes to the task applier in shared seq order and resets it on reset', async () => {
    const ops: string[] = [];
    const entries: MachineActionStreamEntry[] = [
      configEntry(1),
      taskChange(2),
      startCommand(3),
      taskChange(4, 'legacy_transition'),
    ];
    const harness = createGateway(entries);
    const memory = createStore();
    const { config, task } = createAppliers(ops);
    const stream = createMachineActionStream({
      machineId: 'machine-1',
      runtime: createNodeMachineActionRuntime(),
      gateway: harness.gateway,
      store: memory.store,
      applier: createMachineActionStreamApplier({
        config,
        task,
        command: {
          reset: () => undefined,
          apply: async (entry) => {
            ops.push(`command:${entry.seq}`);
          },
        },
      }),
    });

    await stream.start();

    expect(ops).toEqual([
      'config:reset',
      'config:1',
      'task:2:upsert',
      'command:3',
      'task:4:upsert',
    ]);
    expect(stream.appliedSeq()).toBe(4);
    stream.stop();
  });
});

describe('machine action stream applier concurrency lanes', () => {
  function classifier() {
    return createMachineActionStreamApplier({
      config: { reset: () => undefined, apply: async () => undefined },
      command: { reset: () => undefined, apply: async () => undefined },
      task: { reset: () => undefined, apply: async () => undefined },
    });
  }

  test('returns the slot lane key only for an ordinary start command', () => {
    const applier = classifier();
    expect(applier.concurrencyKey?.(startCommand(1))).toBe('agent:room-1:builder:/repo/a');
    expect(applier.concurrencyKey?.(startCommandFor(2, 'Reviewer', 'user.start'))).toBe(
      'agent:room-1:reviewer:/repo/a'
    );
  });

  test('keeps restart-reason starts and every other entry kind as barriers', () => {
    const applier = classifier();
    expect(applier.concurrencyKey?.(startCommandFor(1, 'builder', 'user.restart'))).toBeUndefined();
    expect(
      applier.concurrencyKey?.(startCommandFor(2, 'builder', 'user.start', 'room-1'))
    ).toBeUndefined();
    expect(applier.concurrencyKey?.(restartCommand(3))).toBeUndefined();
    expect(applier.concurrencyKey?.(stopCommand(4))).toBeUndefined();
    expect(
      applier.concurrencyKey?.(
        otherCommand(5, {
          type: 'agent_wake',
          chatroomId: 'room-1',
          workspaceId: 'workspace-1',
          workingDir: '/repo/a',
          roles: ['builder'],
        })
      )
    ).toBeUndefined();
    expect(
      applier.concurrencyKey?.(
        otherCommand(6, { type: 'team_switch', chatroomId: 'room-1', entryPointRole: 'builder' })
      )
    ).toBeUndefined();
    expect(
      applier.concurrencyKey?.(
        otherCommand(7, {
          type: 'task_complete',
          chatroomId: 'room-1',
          role: 'builder',
          taskId: 'task-1',
        })
      )
    ).toBeUndefined();
    expect(
      applier.concurrencyKey?.(otherCommand(8, { type: 'task_promote', chatroomId: 'room-1' }))
    ).toBeUndefined();
    expect(applier.concurrencyKey?.(configEntry(9))).toBeUndefined();
    expect(applier.concurrencyKey?.(taskChange(10))).toBeUndefined();
  });

  test('two contiguous starts for different roles overlap through the composite applier', async () => {
    const ops: string[] = [];
    const entries: MachineActionStreamEntry[] = [
      startCommandFor(1, 'builder', 'user.start'),
      startCommandFor(2, 'reviewer', 'user.start'),
    ];
    const harness = createGateway(entries);
    const memory = createStore();
    const { config, task } = createAppliers(ops);
    const started: number[] = [];
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    const stream = createMachineActionStream({
      machineId: 'machine-1',
      runtime: createNodeMachineActionRuntime(),
      gateway: harness.gateway,
      store: memory.store,
      applier: createMachineActionStreamApplier({
        config,
        task,
        command: {
          reset: () => undefined,
          apply: async (entry) => {
            started.push(entry.seq);
            if (entry.seq === 1) await firstGate;
            else await secondGate;
          },
        },
      }),
    });

    const running = stream.start();
    await vi.waitFor(() => expect(started).toEqual([1, 2]));
    expect(stream.appliedSeq()).toBe(0);
    expect(memory.saved).toEqual([0]);

    releaseFirst();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stream.appliedSeq()).toBe(0);
    expect(memory.saved).toEqual([0]);

    releaseSecond();
    await running;

    expect(stream.appliedSeq()).toBe(2);
    expect(memory.saved).toEqual([0, 2]);
    expect(harness.acknowledged()).toBe(2);
    stream.stop();
  });

  test('a stop after a start run waits for the run to resolve', async () => {
    const ops: string[] = [];
    const entries: MachineActionStreamEntry[] = [
      startCommandFor(1, 'builder', 'user.start'),
      startCommandFor(2, 'reviewer', 'user.start'),
      stopCommand(3),
    ];
    const harness = createGateway(entries);
    const memory = createStore();
    const { config, task } = createAppliers(ops);
    const events: string[] = [];
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    const stream = createMachineActionStream({
      machineId: 'machine-1',
      runtime: createNodeMachineActionRuntime(),
      gateway: harness.gateway,
      store: memory.store,
      applier: createMachineActionStreamApplier({
        config,
        task,
        command: {
          reset: () => undefined,
          apply: async (entry) => {
            if (entry.command.type === 'agent.requestStart') {
              events.push(`start:${entry.seq}`);
              if (entry.seq === 1) await firstGate;
              else await secondGate;
              events.push(`end:${entry.seq}`);
              return;
            }
            events.push(`stop:${entry.seq}`);
          },
        },
      }),
    });

    const running = stream.start();
    await vi.waitFor(() => expect(events).toEqual(['start:1', 'start:2']));
    expect(events).not.toContain('stop:3');

    releaseFirst();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toEqual(['start:1', 'start:2', 'end:1']);
    expect(stream.appliedSeq()).toBe(0);

    releaseSecond();
    await running;

    expect(events).toEqual(['start:1', 'start:2', 'end:1', 'end:2', 'stop:3']);
    expect(stream.appliedSeq()).toBe(3);
    stream.stop();
  });
});
