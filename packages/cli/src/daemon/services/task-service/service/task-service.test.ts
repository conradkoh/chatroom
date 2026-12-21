import { getFunctionName } from 'convex/server';
import { describe, expect, test, vi } from 'vitest';

import { createTaskService } from './task-service.js';
import { api } from '../../../../api.js';
import { TaskAssigneeType } from '../../../domain/entities/assigned-task.js';
import { createInMemoryTaskDeliverySnapshotStore } from '../infrastructure/repository/in-memory-task-delivery-snapshot-store.js';
import { createInMemoryTaskHandoffRepository } from '../infrastructure/repository/task-handoff-repository.js';

function backendRow() {
  return {
    taskId: 'task-1',
    chatroomId: 'room-1',
    status: 'pending' as const,
    assignedTo: 'user-1',
    updatedAt: 1000,
    createdAt: 900,
    agentConfig: {
      role: 'builder',
      machineId: 'machine-1',
      agentHarness: 'cursor-sdk',
      model: 'gpt-4',
      workingDir: '/tmp/ws',
    },
    taskContent: 'Do the thing',
  };
}

/** Parks a task through the uncovered-turn ladder: nudge, restart, nudge in a new session, park. */
async function parkUncoveredTurn(
  service: ReturnType<typeof createTaskService>,
  args: { chatroomId: string; role: string; taskId: string }
): Promise<void> {
  await service.decideUncoveredTurnEnd({ ...args, sessionKey: '1:a' }); // nudge
  service.confirmNudgeSent({ ...args, sessionKey: '1:a' });
  await service.decideUncoveredTurnEnd({ ...args, sessionKey: '1:a' }); // restart-session
  await service.decideUncoveredTurnEnd({ ...args, sessionKey: '2:b' }); // nudge
  service.confirmNudgeSent({ ...args, sessionKey: '2:b' });
  await service.decideUncoveredTurnEnd({ ...args, sessionKey: '2:b' }); // park
}

function activeTask(overrides: Record<string, unknown> = {}) {
  return {
    taskId: 'task-1',
    chatroomId: 'room-1',
    status: 'in_progress' as const,
    assignedTo: 'builder',
    updatedAt: 2_000,
    createdAt: 1_000,
    agentConfig: { role: 'builder', machineId: 'machine-1' },
    ...overrides,
  };
}

function recoveryService(
  {
    statuses,
    mutation = vi.fn(async () => ({ released: true, status: 'pending', updatedAt: 3_000 })),
    query = vi.fn(async () => statuses),
    handoffRepository = createInMemoryTaskHandoffRepository(),
  }: {
    statuses: readonly ReturnType<typeof activeTask>[];
    mutation?: ReturnType<typeof vi.fn>;
    query?: ReturnType<typeof vi.fn>;
    handoffRepository?:
      ReturnType<typeof createInMemoryTaskHandoffRepository> | Record<string, unknown>;
  } = { statuses: [] }
) {
  const service = createTaskService({
    sessionId: 'session-1',
    machineId: 'machine-1',
    convexUrl: 'http://test:3210',
    configurationService: { get: () => undefined } as never,
    handoffRepository: handoffRepository as never,
    backend: { mutation: mutation as never, query: query as never },
    lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
  });
  return { service, mutation, query, handoffRepository };
}

describe('TaskService.recoverInFlightTasks', () => {
  test('scopes the placement-derived feed to the recovered chatroom and role', async () => {
    const { service, query, mutation } = recoveryService({
      statuses: [activeTask({ taskId: 'task-1' })],
    });

    await expect(
      service.recoverInFlightTasks({ chatroomId: 'room-1', role: 'Builder', mode: 'explicit' })
    ).resolves.toEqual({ released: 1, skipped: 0 });

    expect(query).toHaveBeenCalledWith(api.daemon.taskStatus.listActive, {
      sessionId: 'session-1',
      machineId: 'machine-1',
      chatroomId: 'room-1',
      role: 'Builder',
    });
    expect(mutation).toHaveBeenCalledWith(
      api.tasks.releaseTaskAfterTurnFailure,
      expect.objectContaining({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' })
    );
    service.stopTaskInbox();
  });

  test('uses one machine status query and releases acknowledged and in-progress tasks absent locally', async () => {
    const statuses = [
      activeTask({ taskId: 'acknowledged', status: 'acknowledged' }),
      activeTask({ taskId: 'in-progress', status: 'in_progress' }),
    ];
    const { service, query, mutation } = recoveryService({ statuses });

    await expect(service.recoverInFlightTasks({ mode: 'automatic' })).resolves.toEqual({
      released: 2,
      skipped: 0,
    });

    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(api.daemon.taskStatus.listActive, {
      sessionId: 'session-1',
      machineId: 'machine-1',
    });
    expect(mutation.mock.calls).toEqual([
      [
        api.tasks.releaseTaskAfterTurnFailure,
        {
          sessionId: 'session-1',
          chatroomId: 'room-1',
          role: 'builder',
          taskId: 'acknowledged',
        },
      ],
      [
        api.tasks.releaseTaskAfterTurnFailure,
        {
          sessionId: 'session-1',
          chatroomId: 'room-1',
          role: 'builder',
          taskId: 'in-progress',
        },
      ],
    ]);
    expect(query.mock.calls.map(([fn]) => fn)).toEqual([api.daemon.taskStatus.listActive]);
    service.stopTaskInbox();
  });

  test('filters statuses outside the machine, selected room, selected role, and in-flight states', async () => {
    const { service, mutation } = recoveryService({
      statuses: [
        activeTask({ taskId: 'pending', status: 'pending' }),
        activeTask({ taskId: 'pending-again', status: 'pending' }),
        activeTask({
          taskId: 'other-machine',
          agentConfig: { role: 'builder', machineId: 'machine-2' },
        }),
        activeTask({
          taskId: 'other-role',
          agentConfig: { role: 'reviewer', machineId: 'machine-1' },
          assignedTo: 'reviewer',
        }),
        activeTask({ taskId: 'wrong-assignee', assignedTo: 'reviewer' }),
        activeTask({ taskId: 'other-room', chatroomId: 'room-2' }),
        activeTask({
          taskId: 'selected',
          agentConfig: { role: 'Builder', machineId: 'machine-1' },
          assignedTo: 'BUILDER',
        }),
      ],
    });

    await expect(
      service.recoverInFlightTasks({ chatroomId: 'room-1', role: 'builder', mode: 'automatic' })
    ).resolves.toEqual({ released: 1, skipped: 6 });
    expect(mutation).toHaveBeenCalledTimes(1);
    expect(mutation).toHaveBeenCalledWith(
      api.tasks.releaseTaskAfterTurnFailure,
      expect.objectContaining({ taskId: 'selected' })
    );
    service.stopTaskInbox();
  });

  test('automatic mode skips latest-handoff coverage and exhausted tasks', async () => {
    const repository = {
      getLatest: vi.fn(async () => ({ taskIds: ['covered'] })),
      close: vi.fn(),
      record: vi.fn(),
    };
    const { service, mutation } = recoveryService({
      statuses: [
        activeTask({ taskId: 'covered' }),
        activeTask({ taskId: 'exhausted' }),
        activeTask({ taskId: 'eligible' }),
      ],
      handoffRepository: repository,
    });
    const exhaustedArgs = { chatroomId: 'room-1', role: 'builder', taskId: 'exhausted' };
    await parkUncoveredTurn(service, exhaustedArgs);

    await expect(service.recoverInFlightTasks({ mode: 'automatic' })).resolves.toEqual({
      released: 1,
      skipped: 2,
    });
    expect(repository.getLatest).toHaveBeenCalledTimes(1);
    expect(
      mutation.mock.calls.filter(([, args]) => (args as { taskId?: string }).taskId === 'eligible')
    ).toHaveLength(1);
    expect(mutation).toHaveBeenCalledWith(
      api.tasks.releaseTaskAfterTurnFailure,
      expect.objectContaining({ taskId: 'eligible' })
    );
    service.stopTaskInbox();
  });

  test('explicit mode overrides handoff coverage and clears role redelivery tracking', async () => {
    const repository = {
      getLatest: vi.fn(async () => ({ taskIds: ['covered'] })),
      close: vi.fn(),
      record: vi.fn(),
    };
    const { service, mutation } = recoveryService({
      statuses: [activeTask({ taskId: 'covered' })],
      handoffRepository: repository,
    });
    const exhaustedArgs = { chatroomId: 'room-1', role: 'builder', taskId: 'covered' };
    await parkUncoveredTurn(service, exhaustedArgs);
    expect(service.isRedeliveryExhausted(exhaustedArgs)).toBe(true);

    await expect(
      service.recoverInFlightTasks({ chatroomId: 'room-1', role: 'BUILDER', mode: 'explicit' })
    ).resolves.toEqual({ released: 1, skipped: 0 });
    expect(service.isRedeliveryExhausted(exhaustedArgs)).toBe(false);
    expect(repository.getLatest).not.toHaveBeenCalled();
    expect(mutation).toHaveBeenCalledWith(
      api.tasks.releaseTaskAfterTurnFailure,
      expect.objectContaining({ taskId: 'covered' })
    );
    service.stopTaskInbox();
  });

  test('a newer local timestamp is not regressed by an older release response', async () => {
    const taskAtNewerTime = activeTask({ status: 'pending', updatedAt: 4_000 });
    const { service, query, mutation } = recoveryService({
      statuses: [activeTask({ updatedAt: 2_000 })],
      mutation: vi.fn(async () => ({ released: true, status: 'pending', updatedAt: 3_000 })),
      query: vi
        .fn()
        .mockResolvedValueOnce([taskAtNewerTime])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([activeTask({ updatedAt: 2_000 })]),
    });
    await service.startTaskInbox();
    await service.recoverInFlightTasks({ chatroomId: 'room-1', role: 'builder', mode: 'explicit' });
    expect(query).toHaveBeenCalledTimes(3);
    expect(mutation).toHaveBeenCalledTimes(1);
    expect(service.listTasksForRole('room-1', 'builder')).toMatchObject([
      { taskId: 'task-1', status: 'pending', updatedAt: 4_000 },
    ]);
    service.stopTaskInbox();
  });

  test('read failure rejects and a retry performs a fresh read', async () => {
    const query = vi
      .fn()
      .mockRejectedValueOnce(new Error('read failed'))
      .mockResolvedValueOnce([activeTask()]);
    const { service, mutation } = recoveryService({ statuses: [], query });
    await expect(service.recoverInFlightTasks({ mode: 'automatic' })).rejects.toThrow(
      'read failed'
    );
    await expect(service.recoverInFlightTasks({ mode: 'automatic' })).resolves.toEqual({
      released: 1,
      skipped: 0,
    });
    expect(query).toHaveBeenCalledTimes(2);
    expect(mutation).toHaveBeenCalledTimes(1);
    service.stopTaskInbox();
  });

  test('partial release failure rejects and retry rereads without regressing the first release', async () => {
    const statuses = [activeTask({ taskId: 'first' }), activeTask({ taskId: 'second' })];
    const query = vi.fn(async () => statuses);
    const mutation = vi
      .fn()
      .mockResolvedValueOnce({ released: true, status: 'pending', updatedAt: 3_000 })
      .mockRejectedValueOnce(new Error('release failed'))
      .mockResolvedValueOnce({ released: false, status: 'pending', updatedAt: 3_000 })
      .mockResolvedValueOnce({ released: true, status: 'pending', updatedAt: 4_000 });
    const { service } = recoveryService({ statuses, query, mutation });

    await expect(service.recoverInFlightTasks({ mode: 'automatic' })).rejects.toThrow(
      'release failed'
    );
    await expect(service.recoverInFlightTasks({ mode: 'automatic' })).resolves.toEqual({
      released: 1,
      skipped: 1,
    });
    expect(query).toHaveBeenCalledTimes(2);
    expect(
      mutation.mock.calls.map(([fn, args]) => [fn, (args as { taskId: string }).taskId])
    ).toEqual([
      [api.tasks.releaseTaskAfterTurnFailure, 'first'],
      [api.tasks.releaseTaskAfterTurnFailure, 'second'],
      [api.tasks.releaseTaskAfterTurnFailure, 'first'],
      [api.tasks.releaseTaskAfterTurnFailure, 'second'],
    ]);
    service.stopTaskInbox();
  });
});

describe('TaskService.listMachineTaskRolesForChatroom', () => {
  test('queries once and returns normalized distinct roles for assigned tasks on this machine and room', async () => {
    const { service, query, mutation } = recoveryService({
      statuses: [
        activeTask({
          agentConfig: { role: 'Builder', machineId: 'MACHINE-1' },
          assignedTo: 'builder',
        }),
        activeTask({
          taskId: 'duplicate',
          agentConfig: { role: 'BUILDER', machineId: 'machine-1' },
          assignedTo: 'BUILDER',
        }),
        activeTask({
          taskId: 'review',
          agentConfig: { role: 'Reviewer', machineId: 'machine-1' },
          assignedTo: 'REVIEWER',
        }),
        activeTask({
          taskId: 'other-room',
          chatroomId: 'room-2',
          agentConfig: { role: 'other', machineId: 'machine-1' },
          assignedTo: 'other',
        }),
        activeTask({
          taskId: 'other-machine',
          agentConfig: { role: 'remote', machineId: 'machine-2' },
          assignedTo: 'remote',
        }),
        activeTask({
          taskId: 'wrong-assignee',
          agentConfig: { role: 'builder', machineId: 'machine-1' },
          assignedTo: 'reviewer',
        }),
      ],
    });

    await expect(service.listMachineTaskRolesForChatroom('ROOM-1')).resolves.toEqual([
      'builder',
      'reviewer',
    ]);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(api.daemon.taskStatus.listActive, {
      sessionId: 'session-1',
      machineId: 'machine-1',
    });
    expect(mutation).not.toHaveBeenCalled();
    service.stopTaskInbox();
  });

  test('propagates backend query failures', async () => {
    const query = vi.fn().mockRejectedValue(new Error('status query failed'));
    const { service, mutation } = recoveryService({ statuses: [], query });
    await expect(service.listMachineTaskRolesForChatroom('room-1')).rejects.toThrow(
      'status query failed'
    );
    expect(query).toHaveBeenCalledTimes(1);
    expect(mutation).not.toHaveBeenCalled();
    service.stopTaskInbox();
  });
});

describe('TaskService.loadAssignedTaskForAction', () => {
  test('returns null for a wrong-room row and the mapped task for the requested room', async () => {
    const query = vi.fn(async () => backendRow());
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      backend: { mutation: vi.fn(async () => undefined), query },
      agentProcessService: {
        getSlot: vi.fn(),
        resumeTurnForSlot: vi.fn(),
        runSerializedForAgent: vi.fn(),
      } as never,
      lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
    } as never);

    await expect(
      service.loadAssignedTaskForAction({
        chatroomId: 'different-room',
        role: 'builder',
        taskId: 'task-1',
      })
    ).resolves.toBeNull();

    await expect(
      service.loadAssignedTaskForAction({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      })
    ).resolves.toMatchObject({
      taskId: 'task-1',
      chatroomId: 'room-1',
      taskContent: 'Do the thing',
    });

    expect(query).toHaveBeenCalledTimes(2);
    expect(query).toHaveBeenCalledWith(api.machines.getAssignedTaskForAction, {
      sessionId: 'session-1',
      machineId: 'machine-1',
      taskId: 'task-1',
      role: 'builder',
    });
  });
});

describe('TaskService feed consumption', () => {
  test('forgetStaleTask evicts local state and is idempotent', async () => {
    const task = backendRow();
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
      backend: {
        mutation: vi.fn().mockResolvedValue({ processed: true }),
        query: vi
          .fn()
          .mockResolvedValueOnce([task])
          .mockResolvedValueOnce([])
          .mockResolvedValue([]),
      },
    });

    await service.startTaskInbox();
    const args = { chatroomId: 'room-1', role: 'builder', taskId: 'task-1' };
    await parkUncoveredTurn(service, args);
    expect(service.isRedeliveryExhausted(args)).toBe(true);

    service.forgetStaleTask(args);
    service.forgetStaleTask(args);

    expect(service.listTasksForRole('room-1', 'builder')).toEqual([]);
    expect(service.debugState('room-1').tasks).toEqual([]);
    expect(service.isRedeliveryExhausted(args)).toBe(false);
    service.stopTaskInbox();
  });

  test('bootstrap recovery releases authoritative acknowledged and in-progress tasks', async () => {
    const tasks = [
      activeTask({ taskId: 'task-acknowledged', status: 'acknowledged' }),
      activeTask({ taskId: 'task-in-progress', status: 'in_progress' }),
    ];
    const mutation = vi.fn().mockResolvedValue({
      released: true,
      status: 'pending',
      updatedAt: 3_000,
    });
    const repository = {
      record: vi.fn(),
      getLatest: vi.fn().mockResolvedValue(null),
      listForChatroom: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    };
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: repository,
      lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
      backend: {
        mutation,
        // The startup snapshot and the automatic recovery read both see the
        // in-flight rows from the placement-derived feed.
        query: vi
          .fn()
          .mockResolvedValueOnce(tasks)
          .mockResolvedValueOnce(tasks)
          .mockResolvedValue([]),
      },
    });

    await service.startTaskInbox();

    expect(repository.getLatest).toHaveBeenCalledWith('room-1', 'builder');
    expect(
      mutation.mock.calls
        .filter(([, args]) => typeof args === 'object' && args !== null && 'role' in args)
        .map(([, args]) => (args as { taskId: string }).taskId)
    ).toEqual(['task-acknowledged', 'task-in-progress']);
    expect(service.listTasksForRole('room-1', 'builder').map((task) => task.status)).toEqual([
      'pending',
      'pending',
    ]);
    service.stopTaskInbox();
  });

  test('bootstrap recovery leaves a handoff-covered in-progress task untouched', async () => {
    const task = {
      taskId: 'task-covered',
      chatroomId: 'room-1',
      status: 'in_progress' as const,
      assignedTo: 'builder',
      updatedAt: 2_000,
      createdAt: 1_000,
      agentConfig: { role: 'builder', machineId: 'machine-1' },
    };
    const mutation = vi.fn().mockResolvedValue({ recorded: true });
    const repository = {
      record: vi.fn(),
      getLatest: vi.fn().mockResolvedValue({ taskIds: ['task-covered'] }),
      listForChatroom: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    };
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: repository,
      lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
      backend: {
        mutation,
        query: vi
          .fn()
          .mockResolvedValueOnce([task])
          .mockResolvedValueOnce([task])
          .mockResolvedValue([]),
      },
    });

    await service.startTaskInbox();

    expect(
      mutation.mock.calls.filter(
        ([, args]) => typeof args === 'object' && args !== null && 'role' in args
      )
    ).toHaveLength(0);
    expect(service.listTasksForRole('room-1', 'builder')).toMatchObject([
      { taskId: 'task-covered', status: 'in_progress' },
    ]);
  });

  test('rehydrates a pending task from the authoritative status feed', async () => {
    const statusTask = {
      taskId: 'task-rehydrated',
      chatroomId: 'room-1',
      status: 'pending',
      assignedTo: 'builder',
      updatedAt: 2_000,
      createdAt: 1_000,
      agentConfig: { role: 'builder', machineId: 'machine-1' },
    };
    const query = vi
      .fn()
      .mockResolvedValueOnce([statusTask])
      .mockResolvedValueOnce([])
      .mockResolvedValue([]);
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
      backend: { mutation: vi.fn(async () => ({ processed: true })), query },
    });

    await service.startTaskInbox();

    expect(service.listTasksForRole('room-1', 'builder')).toMatchObject([
      { taskId: 'task-rehydrated', status: 'pending', updatedAt: 2_000 },
    ]);
    service.stopTaskInbox();
  });

  test('bootstrap recovery keeps handoff-covered and V2 exhausted tasks parked', async () => {
    const tasks = [activeTask({ taskId: 'covered' }), activeTask({ taskId: 'exhausted' })];
    const mutation = vi.fn().mockResolvedValue({ recorded: true });
    const repository = {
      record: vi.fn(),
      getLatest: vi.fn().mockResolvedValue({ taskIds: ['covered'] }),
      listForChatroom: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    };
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: repository,
      lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
      backend: {
        mutation,
        query: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce(tasks).mockResolvedValue([]),
      },
    });
    const exhaustedArgs = { chatroomId: 'room-1', role: 'builder', taskId: 'exhausted' };
    await parkUncoveredTurn(service, exhaustedArgs);

    await service.startTaskInbox();

    expect(repository.getLatest).toHaveBeenCalledWith('room-1', 'builder');
    expect(
      mutation.mock.calls.filter(
        ([, args]) => typeof args === 'object' && args !== null && 'role' in args
      )
    ).toHaveLength(0);
    service.stopTaskInbox();
  });

  test('bootstrap recovery retries a transient status read failure with backoff', async () => {
    vi.useFakeTimers();
    try {
      const task = activeTask({ taskId: 'backend-only' });
      const query = vi
        .fn()
        .mockRejectedValueOnce(new Error('initial status read failure'))
        .mockRejectedValueOnce(new Error('temporary recovery read failure'))
        .mockResolvedValueOnce([task])
        .mockResolvedValue([]);
      const mutation = vi
        .fn()
        .mockResolvedValue({ released: true, status: 'pending', updatedAt: 3_000 });
      const { service } = recoveryService({ statuses: [], query, mutation });

      await service.startTaskInbox();
      expect(query).toHaveBeenCalledTimes(2);
      expect(mutation).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(999);
      expect(query).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);

      expect(query).toHaveBeenCalledTimes(3);
      expect(mutation).toHaveBeenCalledWith(
        api.tasks.releaseTaskAfterTurnFailure,
        expect.objectContaining({ taskId: 'backend-only' })
      );
      service.stopTaskInbox();
    } finally {
      vi.useRealTimers();
    }
  });

  test('bootstrap recovery retries a transient release failure and cancels retry on stop', async () => {
    vi.useFakeTimers();
    try {
      const task = activeTask({ taskId: 'release-retry' });
      const query = vi
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([task])
        .mockResolvedValue([]);
      const mutation = vi
        .fn()
        .mockRejectedValueOnce(new Error('temporary release failure'))
        .mockResolvedValue({ released: true, status: 'pending', updatedAt: 3_000 });
      const { service } = recoveryService({ statuses: [], query, mutation });

      await service.startTaskInbox();
      expect(mutation).toHaveBeenCalledTimes(1);
      expect(query).toHaveBeenCalledTimes(2);
      service.stopTaskInbox();

      await vi.advanceTimersByTimeAsync(30_000);
      expect(query).toHaveBeenCalledTimes(2);
      expect(mutation).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test('status reconciliation joins an in-flight bootstrap retry', async () => {
    vi.useFakeTimers();
    try {
      let resolveRetry: ((tasks: readonly ReturnType<typeof activeTask>[]) => void) | undefined;
      const query = vi
        .fn()
        .mockResolvedValueOnce([]) // initial status snapshot
        .mockRejectedValueOnce(new Error('temporary read failure'))
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveRetry = resolve;
            })
        );
      let onStatusUpdate: ((tasks: readonly ReturnType<typeof activeTask>[]) => void) | undefined;
      const wsClient = {
        onUpdate: vi.fn((queryRef, _args, callback) => {
          if (queryRef === api.daemon.taskStatus.listActive) {
            onStatusUpdate = callback as typeof onStatusUpdate;
          }
          return vi.fn();
        }),
      } as never;
      const { service } = recoveryService({ statuses: [], query });

      await service.startTaskInbox(wsClient);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(query).toHaveBeenCalledTimes(3);

      onStatusUpdate?.([activeTask()]);
      expect(query).toHaveBeenCalledTimes(3);

      resolveRetry?.([]);
      await Promise.resolve();
      service.stopTaskInbox();
    } finally {
      vi.useRealTimers();
    }
  });

  test('adopts a permanent task from the feed and notifies the role', async () => {
    const feedTask = {
      ...activeTask({ taskId: 'task-1', status: 'pending', updatedAt: 2_000, createdAt: 2_000 }),
      assignee: { type: TaskAssigneeType.Permanent },
    };
    const mutation: ReturnType<typeof vi.fn> = vi.fn(async () => ({ processed: true }));
    const query = vi.fn().mockResolvedValueOnce([feedTask]).mockResolvedValue([]);
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
      backend: { mutation, query } as never,
    });
    const notifications: unknown[] = [];
    service.subscribe((notification) => {
      notifications.push(notification);
    });

    await service.startTaskInbox();

    expect(service.listTasksForRole('room-1', 'builder')).toHaveLength(1);
    await vi.waitFor(() => expect(notifications).toHaveLength(1));
    expect(notifications[0]).toMatchObject({
      kind: 'feed-changed',
      chatroomId: 'room-1',
      role: 'builder',
      tasks: [expect.objectContaining({ taskId: 'task-1' })],
    });
    expect(mutation).not.toHaveBeenCalled();
    service.stopTaskInbox();
  });

  test('adopts an ephemeral task from the feed without acknowledgement writes', async () => {
    const feedTask = {
      ...activeTask({ taskId: 'task-1', status: 'pending', updatedAt: 1_000, createdAt: 900 }),
      assignee: {
        type: TaskAssigneeType.Ephemeral,
        ephemeral: {
          agentHarness: 'cursor-sdk',
          model: 'gpt-4',
          workingDir: '/tmp/ws',
        },
      },
    };
    const query = vi.fn().mockResolvedValueOnce([feedTask]).mockResolvedValue([]);
    const mutation: ReturnType<typeof vi.fn> = vi.fn(async () => ({ processed: true }));
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      backend: { mutation, query },
      lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
    } as never);

    await service.startTaskInbox();

    expect(service.listTasksForRole('room-1', 'builder')).toMatchObject([
      {
        taskId: 'task-1',
        chatroomId: 'room-1',
        status: 'pending',
        agentConfig: {
          role: 'builder',
          machineId: 'machine-1',
        },
        assignee: {
          type: TaskAssigneeType.Ephemeral,
          ephemeral: {
            agentHarness: 'cursor-sdk',
            model: 'gpt-4',
            workingDir: '/tmp/ws',
          },
        },
      },
    ]);
    expect(mutation).toHaveBeenCalledTimes(0);
    service.stopTaskInbox();
  });

  test('wakes a changed role once and ignores a duplicate feed emit', async () => {
    const task = activeTask({
      taskId: 'task-1',
      status: 'pending',
      updatedAt: 1_000,
      createdAt: 900,
    });
    const mutation = vi.fn(async () => ({ processed: true }));
    const query = vi.fn().mockResolvedValue([]);
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
      backend: { mutation, query },
    });
    const notifications: unknown[] = [];
    service.subscribe((notification) => {
      notifications.push(notification);
    });
    let onFeed: ((rows: readonly unknown[]) => void) | undefined;
    const wsClient = {
      onUpdate: vi.fn((_queryRef, _args, callback) => {
        onFeed = callback as typeof onFeed;
        return () => {};
      }),
    };

    await service.startTaskInbox(wsClient as never);
    onFeed?.([task]);
    await vi.waitFor(() => expect(notifications).toHaveLength(1));
    expect(notifications[0]).toMatchObject({
      kind: 'feed-changed',
      chatroomId: 'room-1',
      role: 'builder',
      tasks: [expect.objectContaining({ taskId: 'task-1' })],
    });
    expect(service.listTasksForRole('room-1', 'builder')).toHaveLength(1);

    onFeed?.([task]);
    await Promise.resolve();
    await Promise.resolve();
    expect(notifications).toHaveLength(1);

    onFeed?.([{ ...task, updatedAt: 3_000 }]);
    await vi.waitFor(() => expect(notifications).toHaveLength(2));
    expect(mutation).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalled();
    service.stopTaskInbox();
  });

  test('wakes only the role whose feed entry changed', async () => {
    const builderTask = activeTask({
      taskId: 'task-builder',
      status: 'pending',
      updatedAt: 1_000,
    });
    const reviewerTask = activeTask({
      taskId: 'task-reviewer',
      status: 'pending',
      assignedTo: 'reviewer',
      updatedAt: 1_000,
      agentConfig: { role: 'reviewer', machineId: 'machine-1' },
    });
    const query = vi.fn().mockResolvedValueOnce([builderTask, reviewerTask]).mockResolvedValue([]);
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
      backend: { mutation: vi.fn(async () => ({ processed: true })), query },
    });
    const notifications: { kind: string; role?: string; tasks?: readonly unknown[] }[] = [];
    service.subscribe((notification) => {
      notifications.push(notification as never);
    });
    let onFeed: ((rows: readonly unknown[]) => void) | undefined;
    const wsClient = {
      onUpdate: vi.fn((_queryRef, _args, callback) => {
        onFeed = callback as typeof onFeed;
        return () => {};
      }),
    };

    await service.startTaskInbox(wsClient as never);
    await vi.waitFor(() => expect(notifications).toHaveLength(2));

    const bumpedBuilder = { ...builderTask, updatedAt: 4_000 };
    onFeed?.([bumpedBuilder, reviewerTask]);
    await vi.waitFor(() => expect(notifications).toHaveLength(3));

    expect(notifications.slice(2)).toEqual([
      {
        kind: 'feed-changed',
        chatroomId: 'room-1',
        role: 'builder',
        tasks: [bumpedBuilder],
      },
    ]);
    service.stopTaskInbox();
  });

  test('rejects a malformed feed payload and keeps the prior read model', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const task = activeTask({ taskId: 'task-1', status: 'pending', updatedAt: 1_000 });
    const query = vi.fn().mockResolvedValueOnce([task]).mockResolvedValue([]);
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
      backend: { mutation: vi.fn(async () => ({ processed: true })), query },
    });
    const notifications: unknown[] = [];
    service.subscribe((notification) => {
      notifications.push(notification);
    });
    let onFeed: ((rows: readonly unknown[]) => void) | undefined;
    const wsClient = {
      onUpdate: vi.fn((_queryRef, _args, callback) => {
        onFeed = callback as typeof onFeed;
        return () => {};
      }),
    };

    try {
      await service.startTaskInbox(wsClient as never);
      await vi.waitFor(() => expect(notifications).toHaveLength(1));

      onFeed?.([{ ...task, status: 'completed' }]);
      await vi.waitFor(() =>
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining('Invalid daemon.taskStatus.listActive payload')
        )
      );
      expect(notifications).toHaveLength(1);
      expect(service.listTasksForRole('room-1', 'builder')).toMatchObject([
        { taskId: 'task-1', status: 'pending' },
      ]);
    } finally {
      service.stopTaskInbox();
      warn.mockRestore();
    }
  });
});

function trackerService(
  mutation: ReturnType<typeof vi.fn>,
  query?: ReturnType<typeof vi.fn>,
  options: {
    lifecycleOutbox?: { enqueue: (fact: unknown) => Promise<unknown> };
    now?: () => number;
  } = {}
) {
  return createTaskService({
    sessionId: 'session-1',
    machineId: 'machine-1',
    convexUrl: 'http://test:3210',
    configurationService: { get: () => undefined } as never,
    handoffRepository: createInMemoryTaskHandoffRepository(),
    backend: { mutation, query: query ?? vi.fn().mockResolvedValue([]) },
    lifecycleOutbox: options.lifecycleOutbox ?? { enqueue: vi.fn(async () => undefined) },
    ...(options.now ? { now: options.now } : {}),
  } as never);
}

describe('TaskService feed departure check', () => {
  function departureHarness(
    options: { exists?: boolean; presenceError?: Error; deferPresence?: boolean } = {}
  ) {
    const task = activeTask({ taskId: 'task-1', status: 'in_progress', updatedAt: 2_000 });
    const listActiveName = getFunctionName(api.daemon.taskStatus.listActive);
    const getTaskPresenceName = getFunctionName(api.daemon.taskStatus.getTaskPresence);
    const queries: { name: string; args: Record<string, unknown> }[] = [];
    let feed: unknown[] = [task];
    let resolvePresence: ((value: { exists: boolean }) => void) | undefined;
    const query = vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      const name = getFunctionName(fn as never);
      queries.push({ name, args });
      if (name === listActiveName) return feed;
      if (name === getTaskPresenceName) {
        if (options.presenceError) throw options.presenceError;
        if (options.deferPresence) {
          return new Promise((resolve) => {
            resolvePresence = resolve;
          });
        }
        return { exists: options.exists ?? false };
      }
      return [];
    });
    const service = trackerService(
      vi.fn(async () => ({ cleared: true })),
      query
    );
    let onFeed: ((rows: readonly unknown[]) => void) | undefined;
    const wsClient = {
      onUpdate: vi.fn(
        (_fn: unknown, _args: unknown, callback: (rows: readonly unknown[]) => void) => {
          onFeed = callback;
          return () => {};
        }
      ),
    };
    return {
      service,
      queries,
      getTaskPresenceName,
      start: async () => {
        await service.startTaskInbox(wsClient as never);
      },
      emitFeed: (next: unknown[]) => {
        feed = next;
        onFeed?.(next);
      },
      resolvePresence: (value: { exists: boolean }) => resolvePresence?.(value),
    };
  }

  test('a departed task with no backend row notifies task-removed', async () => {
    const harness = departureHarness({ exists: false });
    const notifications: unknown[] = [];
    harness.service.subscribe((notification) => {
      notifications.push(notification);
    });
    await harness.start();
    harness.emitFeed([]);

    await vi.waitFor(() =>
      expect(notifications).toContainEqual({
        kind: 'task-removed',
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      })
    );
    expect(harness.queries).toContainEqual({
      name: harness.getTaskPresenceName,
      args: { sessionId: 'session-1', machineId: 'machine-1', taskId: 'task-1' },
    });
    harness.service.stopTaskInbox();
  });

  test('a departed task whose backend row exists does not notify task-removed', async () => {
    const harness = departureHarness({ exists: true });
    const notifications: { kind?: string }[] = [];
    harness.service.subscribe((notification) => {
      notifications.push(notification as never);
    });
    await harness.start();
    harness.emitFeed([]);

    await vi.waitFor(() =>
      expect(harness.queries.some((entry) => entry.name === harness.getTaskPresenceName)).toBe(true)
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(notifications.filter((notification) => notification.kind === 'task-removed')).toEqual(
      []
    );
    harness.service.stopTaskInbox();
  });

  test('a failed presence check logs a warning and does not notify task-removed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const harness = departureHarness({ presenceError: new Error('presence failed') });
      const notifications: { kind?: string }[] = [];
      harness.service.subscribe((notification) => {
        notifications.push(notification as never);
      });
      await harness.start();
      harness.emitFeed([]);

      await vi.waitFor(() =>
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('task presence check failed'))
      );
      expect(notifications.filter((notification) => notification.kind === 'task-removed')).toEqual(
        []
      );
      harness.service.stopTaskInbox();
    } finally {
      warn.mockRestore();
    }
  });

  test('a stopped inbox drops an in-flight presence result', async () => {
    const harness = departureHarness({ deferPresence: true });
    const notifications: { kind?: string }[] = [];
    harness.service.subscribe((notification) => {
      notifications.push(notification as never);
    });
    await harness.start();
    harness.emitFeed([]);

    await vi.waitFor(() =>
      expect(harness.queries.some((entry) => entry.name === harness.getTaskPresenceName)).toBe(true)
    );
    harness.service.stopTaskInbox();
    harness.resolvePresence({ exists: false });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(notifications.filter((notification) => notification.kind === 'task-removed')).toEqual(
      []
    );
  });
});

describe('TaskService provider-failure retries (plan V2, amended 2026-11)', () => {
  test('provider failures never park: 20 consecutive recordTurnFailure calls return parked:false and write no redelivery_exhausted', async () => {
    const mutation = vi.fn().mockResolvedValue({ recorded: true });
    const service = trackerService(mutation);
    const args = { chatroomId: 'room-1', role: 'builder', taskId: 'task-1' };

    for (let attempt = 1; attempt <= 20; attempt += 1) {
      expect(await service.recordTurnFailure(args)).toEqual({ attempts: attempt, parked: false });
    }
    expect(service.isRedeliveryExhausted(args)).toBe(false);
    expect(
      mutation.mock.calls.filter(
        ([, callArgs]) => (callArgs as { reason?: string }).reason === 'redelivery_exhausted'
      )
    ).toHaveLength(0);
  });

  test('a burst of three failures leaves the task live', async () => {
    const mutation = vi.fn().mockResolvedValue({ recorded: true });
    const service = trackerService(mutation);
    const args = { chatroomId: 'room-1', role: 'builder', taskId: 'task-1' };

    // The production incident spent the old cap of three inside 2-9 seconds while
    // the provider was still failing. Three failures must leave the task live.
    expect(await service.recordTurnFailure(args)).toEqual({ attempts: 1, parked: false });
    expect(await service.recordTurnFailure(args)).toEqual({ attempts: 2, parked: false });
    expect(await service.recordTurnFailure(args)).toEqual({ attempts: 3, parked: false });

    expect(service.isRedeliveryExhausted(args)).toBe(false);
    expect(
      mutation.mock.calls.filter(
        ([, callArgs]) => (callArgs as { reason?: string }).reason === 'redelivery_exhausted'
      )
    ).toHaveLength(0);
  });

  test('a user-initiated agent restart resets the failure streak', async () => {
    const mutation = vi.fn().mockResolvedValue({ recorded: true });
    const service = trackerService(mutation);
    const args = { chatroomId: 'room-1', role: 'builder', taskId: 'task-1' };
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await service.recordTurnFailure(args);
    }

    service.clearRedeliveryTracking({ chatroomId: 'room-1', role: 'builder' });

    expect(await service.recordTurnFailure(args)).toEqual({ attempts: 1, parked: false });
  });

  test('a task leaving the feed clears tracking for the task', async () => {
    const task = backendRow();
    const mutation: ReturnType<typeof vi.fn> = vi.fn(async () => ({
      processed: true,
      cleared: true,
      marked: true,
    }));
    const query = vi.fn().mockResolvedValueOnce([task]).mockResolvedValue([]);
    let onFeed: ((rows: readonly unknown[]) => void) | undefined;
    const wsClient = {
      onUpdate: vi.fn((_fn, _args, callback) => {
        onFeed = callback as typeof onFeed;
        return () => {};
      }),
    };
    const service = trackerService(mutation, query);
    await service.startTaskInbox(wsClient as never);
    const args = { chatroomId: 'room-1', role: 'builder', taskId: 'task-1' };
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await service.recordTurnFailure(args);
    }
    await parkUncoveredTurn(service, args);
    expect(service.isRedeliveryExhausted(args)).toBe(true);

    onFeed?.([]);
    await vi.waitFor(() => expect(service.isRedeliveryExhausted(args)).toBe(false));
    // The warning this run wrote is cleared through the explicit reason.
    await vi.waitFor(() =>
      expect(
        mutation.mock.calls.filter(
          ([, callArgs]) =>
            (callArgs as { expectedReason?: string }).expectedReason === 'delivery_retrying'
        ).length
      ).toBeGreaterThanOrEqual(1)
    );
    expect(
      mutation.mock.calls.filter(
        ([, callArgs]) =>
          (callArgs as { expectedReason?: string }).expectedReason === 'task_not_deliverable'
      )
    ).toHaveLength(1);
    service.stopTaskInbox();
  });

  const redeliveryExhaustedWrites = (mutation: ReturnType<typeof vi.fn>) =>
    mutation.mock.calls.filter(
      ([, callArgs]) => (callArgs as { reason?: string }).reason === 'redelivery_exhausted'
    );

  test('ladder: nudge, restart, then nudge again for a new session, then park once', async () => {
    const mutation = vi.fn().mockResolvedValue({ recorded: true });
    const service = trackerService(mutation);
    const args = { chatroomId: 'room-1', role: 'builder', taskId: 'task-1' };

    expect(await service.decideUncoveredTurnEnd({ ...args, sessionKey: '1:a' })).toEqual({
      action: 'nudge',
    });
    service.confirmNudgeSent({ ...args, sessionKey: '1:a' });
    expect(await service.decideUncoveredTurnEnd({ ...args, sessionKey: '1:a' })).toEqual({
      action: 'restart-session',
    });
    expect(await service.decideUncoveredTurnEnd({ ...args, sessionKey: '2:b' })).toEqual({
      action: 'nudge',
    });
    service.confirmNudgeSent({ ...args, sessionKey: '2:b' });
    expect(await service.decideUncoveredTurnEnd({ ...args, sessionKey: '2:b' })).toEqual({
      action: 'park',
    });
    expect(service.isRedeliveryExhausted(args)).toBe(true);
    await vi.waitFor(() => expect(redeliveryExhaustedWrites(mutation)).toHaveLength(1));

    // Further decisions stay parked and do not write the failure again.
    expect(await service.decideUncoveredTurnEnd({ ...args, sessionKey: '3:c' })).toEqual({
      action: 'park',
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(redeliveryExhaustedWrites(mutation)).toHaveLength(1);
  });

  test('ladder: nudge unavailable with no entry restarts the session, never nudges', async () => {
    const service = trackerService(vi.fn().mockResolvedValue({ recorded: true }));
    const args = { chatroomId: 'room-1', role: 'builder', taskId: 'task-1' };

    expect(
      await service.decideUncoveredTurnEnd({ ...args, sessionKey: '1:a', nudgeUnavailable: true })
    ).toEqual({ action: 'restart-session' });
  });

  test('ladder: a decision clears the failure counter, so one later failure does not park', async () => {
    const mutation = vi.fn().mockResolvedValue({ recorded: true });
    const service = trackerService(mutation);
    const args = { chatroomId: 'room-1', role: 'builder', taskId: 'task-1' };

    await service.recordTurnFailure(args);
    await service.recordTurnFailure(args);
    expect(await service.decideUncoveredTurnEnd({ ...args, sessionKey: '1:a' })).toEqual({
      action: 'nudge',
    });
    expect(await service.recordTurnFailure(args)).toEqual({ attempts: 1, parked: false });
    expect(service.isRedeliveryExhausted(args)).toBe(false);
    expect(redeliveryExhaustedWrites(mutation)).toHaveLength(0);
  });

  test('failures do not change the nudge state and never park', async () => {
    const mutation = vi.fn().mockResolvedValue({ recorded: true });
    const service = trackerService(mutation);
    const args = { chatroomId: 'room-1', role: 'builder', taskId: 'task-1' };

    service.confirmNudgeSent({ ...args, sessionKey: '1:a' });
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      expect(await service.recordTurnFailure(args)).toEqual({ attempts: attempt, parked: false });
    }
    // The nudge key survived the failures: the same session restarts rather than nudging.
    expect(await service.decideUncoveredTurnEnd({ ...args, sessionKey: '1:a' })).toEqual({
      action: 'restart-session',
    });
    expect(service.isRedeliveryExhausted(args)).toBe(false);
    expect(redeliveryExhaustedWrites(mutation)).toHaveLength(0);
  });

  test('resetTurnTracking clears the ladder and failure counter but keeps the parked marker', async () => {
    const mutation = vi.fn().mockResolvedValue({ recorded: true });
    const service = trackerService(mutation);
    const counted = { chatroomId: 'room-1', role: 'builder', taskId: 'counted' };
    const nudged = { chatroomId: 'room-1', role: 'builder', taskId: 'nudged' };
    const parked = { chatroomId: 'room-1', role: 'builder', taskId: 'parked' };

    await service.recordTurnFailure(counted);
    await service.recordTurnFailure(counted);
    service.resetTurnTracking(counted);
    expect(await service.recordTurnFailure(counted)).toEqual({ attempts: 1, parked: false });

    service.confirmNudgeSent({ ...nudged, sessionKey: '1:a' });
    service.resetTurnTracking(nudged);
    expect(await service.decideUncoveredTurnEnd({ ...nudged, sessionKey: '1:a' })).toEqual({
      action: 'nudge',
    });

    await parkUncoveredTurn(service, parked);
    service.resetTurnTracking(parked);
    expect(service.isRedeliveryExhausted(parked)).toBe(true);
  });

  test('clearRedeliveryTracking clears the ladder and parked marker for that role only', async () => {
    const service = trackerService(vi.fn().mockResolvedValue({ recorded: true }));
    const builderNudged = { chatroomId: 'room-1', role: 'builder', taskId: 'task-1' };
    const builderParked = { chatroomId: 'room-1', role: 'builder', taskId: 'task-2' };
    const plannerNudged = { chatroomId: 'room-1', role: 'planner', taskId: 'task-3' };

    service.confirmNudgeSent({ ...builderNudged, sessionKey: '1:a' });
    await parkUncoveredTurn(service, builderParked);
    service.confirmNudgeSent({ ...plannerNudged, sessionKey: '1:a' });

    service.clearRedeliveryTracking({ chatroomId: 'room-1', role: 'builder' });

    expect(await service.decideUncoveredTurnEnd({ ...builderNudged, sessionKey: '1:a' })).toEqual({
      action: 'nudge',
    });
    expect(service.isRedeliveryExhausted(builderParked)).toBe(false);
    expect(await service.decideUncoveredTurnEnd({ ...plannerNudged, sessionKey: '1:a' })).toEqual({
      action: 'restart-session',
    });
  });

  test('a daemon-authored pending feed update does not clear the ladder', async () => {
    const task = activeTask({ taskId: 'task-1', status: 'in_progress', updatedAt: 2_000 });
    const mutation: ReturnType<typeof vi.fn> = vi.fn(async () => ({
      processed: true,
      cleared: true,
      marked: true,
    }));
    const query = vi.fn().mockResolvedValueOnce([task]).mockResolvedValue([]);
    let onFeed: ((rows: readonly unknown[]) => void) | undefined;
    const wsClient = {
      onUpdate: vi.fn((_fn, _args, callback) => {
        onFeed = callback as typeof onFeed;
        return () => {};
      }),
    };
    const service = trackerService(mutation, query);
    await service.startTaskInbox(wsClient as never);
    const args = { chatroomId: 'room-1', role: 'builder', taskId: 'task-1' };
    service.confirmNudgeSent({ ...args, sessionKey: '1:a' });

    onFeed?.([{ ...task, status: 'pending', updatedAt: 3_000 }]);
    await vi.waitFor(() =>
      expect(service.listTasksForRole('room-1', 'builder')[0]?.status).toBe('pending')
    );
    service.stopTaskInbox();

    expect(await service.decideUncoveredTurnEnd({ ...args, sessionKey: '1:a' })).toEqual({
      action: 'restart-session',
    });
  });
});

describe('TaskService retry warning (delivery_retrying)', () => {
  const args = { chatroomId: 'room-1', role: 'builder', taskId: 'task-1' };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

  const recordCalls = (mutation: ReturnType<typeof vi.fn>) =>
    mutation.mock.calls.filter(
      ([, callArgs]) => (callArgs as { reason?: string }).reason === 'delivery_retrying'
    );
  const clearCalls = (mutation: ReturnType<typeof vi.fn>) =>
    mutation.mock.calls.filter(
      ([, callArgs]) =>
        (callArgs as { expectedReason?: string }).expectedReason === 'delivery_retrying'
    );

  test('failures 1-3 issue no delivery_retrying record', async () => {
    const mutation = vi.fn().mockResolvedValue({ recorded: true });
    const service = trackerService(mutation);

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await service.recordTurnFailure(args);
    }

    expect(recordCalls(mutation)).toHaveLength(0);
  });

  test('failure 4 issues exactly one delivery_retrying record with the task id', async () => {
    const mutation = vi.fn().mockResolvedValue({ recorded: true });
    const service = trackerService(mutation);

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await service.recordTurnFailure(args);
    }

    await vi.waitFor(() => expect(recordCalls(mutation)).toHaveLength(1));
    expect(recordCalls(mutation)[0][1]).toMatchObject({
      taskId: 'task-1',
      reason: 'delivery_retrying',
    });
  });

  test('failure 5 re-asserts the record (second call, same reason)', async () => {
    const mutation = vi.fn().mockResolvedValue({ recorded: true });
    const service = trackerService(mutation);

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await service.recordTurnFailure(args);
    }

    await vi.waitFor(() => expect(recordCalls(mutation)).toHaveLength(2));
  });

  test('a covered turn after 5 failures issues the explicit clear', async () => {
    const mutation = vi.fn().mockResolvedValue({ recorded: true });
    const service = trackerService(mutation);
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await service.recordTurnFailure(args);
    }

    service.resetTurnTracking(args);

    await vi.waitFor(() => expect(clearCalls(mutation)).toHaveLength(1));
    expect(clearCalls(mutation)[0][1]).toMatchObject({
      taskId: 'task-1',
      expectedReason: 'delivery_retrying',
    });
    await settle();
    expect(clearCalls(mutation)).toHaveLength(1);
  });

  test('a hung warning write does not hold up recordTurnFailure', async () => {
    // The release timer is armed only after recordTurnFailure resolves, so a warning
    // write that never settles must not be awaited.
    const mutation = vi.fn().mockImplementation(async (_ref: unknown, callArgs: unknown) => {
      if ((callArgs as { reason?: string }).reason === 'delivery_retrying') {
        return new Promise(() => {});
      }
      return { recorded: true };
    });
    const service = trackerService(mutation as ReturnType<typeof vi.fn>);

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const result = await Promise.race([
        service.recordTurnFailure(args),
        new Promise((resolve) => setTimeout(() => resolve('timed out'), 50)),
      ]);
      expect(result).toEqual({ attempts: attempt, parked: false });
    }
  });

  test('a covered turn after failure 4 clears only after the record has settled', async () => {
    const calls: string[] = [];
    let releaseRecord: () => void = () => {};
    const recordSettled = new Promise<void>((resolve) => {
      releaseRecord = resolve;
    });
    const mutation = vi.fn().mockImplementation(async (_ref: unknown, callArgs: unknown) => {
      const write = callArgs as { reason?: string; expectedReason?: string };
      if (write.reason === 'delivery_retrying') {
        calls.push('record');
        await recordSettled;
        return { recorded: true };
      }
      if (write.expectedReason === 'delivery_retrying') {
        calls.push('clear');
        return { cleared: true };
      }
      return { ok: true };
    });
    const service = trackerService(mutation as ReturnType<typeof vi.fn>);
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await service.recordTurnFailure(args);
    }
    // Failure 4 is in flight; its warning record is awaited by the backend mock.
    void service.recordTurnFailure(args);
    await vi.waitFor(() => expect(calls).toEqual(['record']));

    service.resetTurnTracking(args);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toEqual(['record']);

    releaseRecord();
    await vi.waitFor(() => expect(calls).toEqual(['record', 'clear']));
  });

  test('the first covered turn in a run probes once even with two failures, and the next issues none', async () => {
    const mutation = vi.fn().mockResolvedValue({ cleared: false });
    const service = trackerService(mutation);
    await service.recordTurnFailure(args);
    await service.recordTurnFailure(args);

    service.resetTurnTracking(args);
    await vi.waitFor(() => expect(clearCalls(mutation)).toHaveLength(1));
    expect(clearCalls(mutation)[0][1]).toMatchObject({
      taskId: 'task-1',
      expectedReason: 'delivery_retrying',
    });

    service.resetTurnTracking(args);
    await settle();
    expect(clearCalls(mutation)).toHaveLength(1);
  });

  test('a covered turn with zero failures sends one probe clear and the second sends none', async () => {
    const mutation = vi.fn().mockResolvedValue({ cleared: false });
    const service = trackerService(mutation);

    service.resetTurnTracking(args);
    await vi.waitFor(() => expect(clearCalls(mutation)).toHaveLength(1));
    service.resetTurnTracking(args);
    await settle();
    expect(clearCalls(mutation)).toHaveLength(1);
  });

  test('decideUncoveredTurnEnd probes once across repeated uncovered turns', async () => {
    const mutation = vi.fn().mockResolvedValue({ cleared: false });
    const service = trackerService(mutation);

    expect(await service.decideUncoveredTurnEnd({ ...args, sessionKey: '1:a' })).toEqual({
      action: 'nudge',
    });
    await vi.waitFor(() => expect(clearCalls(mutation)).toHaveLength(1));

    // The nudge step only commits once delivery confirms it (as in production),
    // so the second uncovered end for the same session takes the restart step.
    service.confirmNudgeSent({ ...args, sessionKey: '1:a' });
    expect(await service.decideUncoveredTurnEnd({ ...args, sessionKey: '1:a' })).toEqual({
      action: 'restart-session',
    });
    await settle();
    expect(clearCalls(mutation)).toHaveLength(1);
  });

  test('forgetStaleTask re-arms the probe so the next covered turn clears again', async () => {
    const mutation = vi.fn().mockResolvedValue({ cleared: false });
    const service = trackerService(mutation);

    service.resetTurnTracking(args);
    await vi.waitFor(() => expect(clearCalls(mutation)).toHaveLength(1));
    service.resetTurnTracking(args);
    await settle();
    expect(clearCalls(mutation)).toHaveLength(1);

    service.forgetStaleTask(args);
    service.resetTurnTracking(args);
    await vi.waitFor(() => expect(clearCalls(mutation)).toHaveLength(2));
  });

  test('recording failures never sends a clear', async () => {
    const mutation = vi.fn().mockResolvedValue({ recorded: true });
    const service = trackerService(mutation);

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await service.recordTurnFailure(args);
    }
    await vi.waitFor(() => expect(recordCalls(mutation)).toHaveLength(2));
    expect(clearCalls(mutation)).toHaveLength(0);
  });

  test('a completed-but-uncovered turn after 4 failures clears the warning', async () => {
    const mutation = vi.fn().mockResolvedValue({ recorded: true });
    const service = trackerService(mutation);
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await service.recordTurnFailure(args);
    }

    expect(await service.decideUncoveredTurnEnd({ ...args, sessionKey: '1:a' })).toEqual({
      action: 'nudge',
    });
    await vi.waitFor(() => expect(clearCalls(mutation)).toHaveLength(1));
  });

  test('a task leaving the feed after the warning clears it', async () => {
    const task = backendRow();
    const mutation: ReturnType<typeof vi.fn> = vi.fn(async () => ({
      processed: true,
      cleared: true,
      marked: true,
    }));
    const query = vi.fn().mockResolvedValueOnce([task]).mockResolvedValue([]);
    let onFeed: ((rows: readonly unknown[]) => void) | undefined;
    const wsClient = {
      onUpdate: vi.fn((_fn, _args, callback) => {
        onFeed = callback as typeof onFeed;
        return () => {};
      }),
    };
    const service = trackerService(mutation, query);
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await service.recordTurnFailure(args);
    }
    await service.startTaskInbox(wsClient as never);
    onFeed?.([]);

    // The in-memory end-of-lifecycle hook and the feed removal branch both
    // clear; the backend is idempotent, so assert at least one explicit clear.
    await vi.waitFor(() =>
      expect(
        mutation.mock.calls.filter(
          ([, callArgs]) =>
            (callArgs as { expectedReason?: string }).expectedReason === 'delivery_retrying'
        ).length
      ).toBeGreaterThanOrEqual(1)
    );
    expect(
      mutation.mock.calls.filter(
        ([, callArgs]) =>
          (callArgs as { expectedReason?: string }).expectedReason === 'task_not_deliverable'
      )
    ).toHaveLength(1);
    service.stopTaskInbox();
  });

  test('a feed removal after a daemon restart clears a persisted warning even with no in-memory record', async () => {
    const task = backendRow();
    const mutation: ReturnType<typeof vi.fn> = vi.fn(async () => ({
      processed: true,
      cleared: true,
      marked: true,
    }));
    const query = vi.fn().mockResolvedValueOnce([task]).mockResolvedValue([]);
    let onFeed: ((rows: readonly unknown[]) => void) | undefined;
    const wsClient = {
      onUpdate: vi.fn((_fn, _args, callback) => {
        onFeed = callback as typeof onFeed;
        return () => {};
      }),
    };
    // Fresh service: no failure was recorded in this daemon run.
    const service = trackerService(mutation, query);

    await service.startTaskInbox(wsClient as never);
    onFeed?.([]);

    await vi.waitFor(() => expect(clearCalls(mutation)).toHaveLength(1));
    service.stopTaskInbox();
  });

  test('a user restart clears the warning and the next failure restarts at attempts=1', async () => {
    const mutation = vi.fn().mockResolvedValue({ recorded: true });
    const service = trackerService(mutation);
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await service.recordTurnFailure(args);
    }

    service.clearRedeliveryTracking({ chatroomId: 'room-1', role: 'builder' });

    await vi.waitFor(() => expect(clearCalls(mutation)).toHaveLength(1));
    expect(await service.recordTurnFailure(args)).toEqual({ attempts: 1, parked: false });
  });

  test('a stalled warning record is followed by its clear, and the redelivery_exhausted park record lands last', async () => {
    const writes: string[] = [];
    let releaseWarningRecord: () => void = () => {};
    const warningRecordSettled = new Promise<void>((resolve) => {
      releaseWarningRecord = resolve;
    });
    const mutation = vi.fn().mockImplementation(async (_ref: unknown, callArgs: unknown) => {
      const write = callArgs as { reason?: string; expectedReason?: string };
      if (write.reason === 'delivery_retrying') {
        writes.push('record:delivery_retrying');
        await warningRecordSettled;
        return { recorded: true };
      }
      if (write.expectedReason === 'delivery_retrying') {
        writes.push('clear:delivery_retrying');
        return { cleared: true };
      }
      if (write.reason === 'redelivery_exhausted') {
        writes.push('record:redelivery_exhausted');
        return { recorded: true };
      }
      return { ok: true };
    });
    const service = trackerService(mutation as ReturnType<typeof vi.fn>);

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await service.recordTurnFailure(args);
    }
    await vi.waitFor(() => expect(writes).toEqual(['record:delivery_retrying']));

    await parkUncoveredTurn(service, args);
    expect(service.isRedeliveryExhausted(args)).toBe(true);

    releaseWarningRecord();
    await vi.waitFor(() =>
      expect(writes).toEqual([
        'record:delivery_retrying',
        'clear:delivery_retrying',
        'record:redelivery_exhausted',
      ])
    );
    await settle();
    expect(writes).toHaveLength(3);
  });
});

describe('TaskService turn-progress confirmation', () => {
  test('clears a stored delivery failure once the agent confirms the task is running', async () => {
    const inProgress = activeTask();
    const mutation: ReturnType<typeof vi.fn> = vi.fn(async () => ({
      released: false,
      status: 'in_progress',
      updatedAt: 2_000,
    }));
    const query = vi
      .fn()
      .mockResolvedValueOnce([inProgress]) // bootstrap status feed
      .mockResolvedValueOnce([inProgress]) // automatic recovery status feed
      .mockResolvedValueOnce([]); // bootstrap pending events
    const service = trackerService(mutation, query);

    await service.startTaskInbox();

    expect(service.listTasksForRole('room-1', 'builder')).toMatchObject([
      { status: 'in_progress' },
    ]);

    // Drop the bootstrap writes so the assertion covers turn progress only.
    mutation.mockClear();

    await service.handleAgentTurnProgress({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
    });

    const cleared = mutation.mock.calls.filter(
      ([fn]) =>
        getFunctionName(fn as never) ===
        getFunctionName(api.daemon.taskStatus.clearDeliveryFailure as never)
    );
    expect(cleared).toHaveLength(1);
    expect(cleared[0]?.[1]).toEqual({
      sessionId: 'session-1',
      machineId: 'machine-1',
      taskId: 'task-1',
    });
    // The clear runs after the receipt mark, so a failed or slow clear never
    // leaves the receipt open.
    expect(mutation.mock.calls.map(([fn]) => getFunctionName(fn as never))).toEqual([
      getFunctionName(api.taskDeliveryReceipts.markStarted as never),
      getFunctionName(api.daemon.taskStatus.clearDeliveryFailure as never),
    ]);
    service.stopTaskInbox();
  });

  test('keeps turn progress successful when the clear mutation fails', async () => {
    const inProgress = activeTask();
    const clearName = getFunctionName(api.daemon.taskStatus.clearDeliveryFailure as never);
    const mutation: ReturnType<typeof vi.fn> = vi.fn(async (fn: unknown) => {
      if (getFunctionName(fn as never) === clearName) throw new Error('clear failed');
      return { released: false, status: 'in_progress', updatedAt: 2_000 };
    });
    const query = vi
      .fn()
      .mockResolvedValueOnce([inProgress]) // bootstrap status feed
      .mockResolvedValueOnce([inProgress]) // automatic recovery status feed
      .mockResolvedValueOnce([]); // bootstrap pending events
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const service = trackerService(mutation, query);

    try {
      await service.startTaskInbox();

      await expect(
        service.handleAgentTurnProgress({
          chatroomId: 'room-1',
          role: 'builder',
          taskId: 'task-1',
        })
      ).resolves.toBeUndefined();

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('turn-progress delivery-failure clear failed')
      );
    } finally {
      warn.mockRestore();
      service.stopTaskInbox();
    }
  });
});

describe('TaskService durable task-read intent and discrepancy detection', () => {
  const acknowledged = activeTask({ status: 'acknowledged', updatedAt: 2_000 });

  function setLocalTasks(
    service: ReturnType<typeof createTaskService>,
    tasks: readonly unknown[]
  ): void {
    (service.taskInboxState as unknown as { replace(tasks: readonly unknown[]): void }).replace(
      tasks
    );
  }

  function createStatusWatcher() {
    const callbacks: ((rows: unknown) => void)[] = [];
    const wsClient = {
      onUpdate: vi.fn((_fn: unknown, _args: unknown, onUpdate: (rows: unknown) => void) => {
        callbacks.push(onUpdate);
        return vi.fn();
      }),
    };
    // `startTaskInbox` subscribes only to the placement-derived status feed.
    return {
      wsClient,
      pushStatuses: (rows: unknown) => callbacks[0]?.(rows),
    };
  }

  test.each(['pending', 'missing'] as const)(
    'enqueues a task_read fact from first progress when local state is %s and backend is acknowledged',
    async (localState) => {
      const clock = 5_000;
      const enqueue = vi.fn(async (_fact: unknown) => ({ success: true }));
      const mutation = vi.fn(async (_fn: unknown, _args?: unknown) => ({
        processed: true,
        marked: true,
        cleared: true,
      }));
      const query = vi
        .fn()
        .mockResolvedValueOnce([acknowledged])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);
      const service = trackerService(mutation, query, {
        lifecycleOutbox: { enqueue },
        now: () => clock,
      });
      await service.startTaskInbox();
      setLocalTasks(
        service,
        localState === 'pending' ? [{ ...acknowledged, status: 'pending' }] : []
      );
      mutation.mockClear();

      await service.handleAgentTurnProgress({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      });

      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(enqueue).toHaveBeenCalledWith({
        kind: 'task_read',
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        expectedStatus: 'acknowledged',
        expectedUpdatedAt: 2_000,
        reason: 'turn_progress',
        revisionKey:
          'task_read:chatroomId=room-1:role=builder:taskId=task-1:expectedStatus=acknowledged:expectedUpdatedAt=2000:reason=turn_progress:emittedAt=5000',
        emittedAt: 5_000,
      });
      const names = mutation.mock.calls.map(([fn]) => getFunctionName(fn as never));
      expect(names).not.toContain(getFunctionName(api.tasks.readTask as never));
      expect(names).toEqual([
        getFunctionName(api.taskDeliveryReceipts.markStarted as never),
        getFunctionName(api.daemon.taskStatus.clearDeliveryFailure as never),
      ]);
      service.stopTaskInbox();
    }
  );

  test('logs a warning and leaves the revision unclaimed when local enqueue fails', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      let clock = 5_000;
      const enqueue = vi
        .fn()
        .mockRejectedValueOnce(new Error('disk full'))
        .mockResolvedValue({ success: true });
      const mutation = vi.fn(async (_fn: unknown, _args?: unknown) => ({
        processed: true,
        marked: true,
        cleared: true,
      }));
      const query = vi
        .fn()
        .mockResolvedValueOnce([acknowledged])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);
      const service = trackerService(mutation, query, {
        lifecycleOutbox: { enqueue },
        now: () => clock,
      });
      await service.startTaskInbox();
      setLocalTasks(service, [{ ...acknowledged, status: 'pending' }]);
      mutation.mockClear();

      await expect(
        service.handleAgentTurnProgress({
          chatroomId: 'room-1',
          role: 'builder',
          taskId: 'task-1',
        })
      ).resolves.toBeUndefined();

      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('task-read intent enqueue failed'));
      expect(mutation.mock.calls.map(([fn]) => getFunctionName(fn as never))).toEqual([
        getFunctionName(api.taskDeliveryReceipts.markStarted as never),
        getFunctionName(api.daemon.taskStatus.clearDeliveryFailure as never),
      ]);

      clock = 35_000;
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      expect(enqueue).toHaveBeenCalledTimes(2);
      expect(enqueue.mock.calls[1]?.[0]).toMatchObject({
        kind: 'task_read',
        reason: 'discrepancy',
        expectedStatus: 'acknowledged',
        expectedUpdatedAt: 2_000,
        emittedAt: 35_000,
      });

      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      expect(enqueue).toHaveBeenCalledTimes(2);
      service.stopTaskInbox();
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  test('enqueues a discrepancy intent at 30 s and clears intent state on in_progress', async () => {
    vi.useFakeTimers();
    try {
      let clock = 5_000;
      const enqueue = vi.fn(async (_fact: unknown) => ({ success: true }));
      const mutation = vi.fn(async (_fn: unknown, _args?: unknown) => ({
        processed: true,
        marked: true,
        cleared: true,
      }));
      const query = vi.fn().mockResolvedValueOnce([acknowledged]).mockResolvedValueOnce([]);
      const { wsClient, pushStatuses } = createStatusWatcher();
      const service = trackerService(mutation, query, {
        lifecycleOutbox: { enqueue },
        now: () => clock,
      });
      await service.startTaskInbox(wsClient as never);
      const progress = (isFirstForTurn: boolean) =>
        service.handleAgentTurnProgress({
          chatroomId: 'room-1',
          role: 'builder',
          taskId: 'task-1',
          isFirstForTurn,
        });

      await progress(false);
      expect(enqueue).not.toHaveBeenCalled();
      clock = 15_000;
      await vi.advanceTimersByTimeAsync(10_000);
      clock = 25_000;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(enqueue).not.toHaveBeenCalled();

      clock = 35_000;
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(enqueue.mock.calls[0]?.[0]).toMatchObject({
        kind: 'task_read',
        expectedStatus: 'acknowledged',
        expectedUpdatedAt: 2_000,
        reason: 'discrepancy',
        emittedAt: 35_000,
      });

      clock = 45_000;
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      expect(enqueue).toHaveBeenCalledTimes(1);

      pushStatuses([activeTask({ status: 'in_progress', updatedAt: 3_000 })]);
      clock = 80_000;
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      expect(enqueue).toHaveBeenCalledTimes(1);

      await progress(false);
      clock = 115_000;
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      expect(enqueue).toHaveBeenCalledTimes(1);
      service.stopTaskInbox();
    } finally {
      vi.useRealTimers();
    }
  });

  test('enqueues a new fact when the backend revision changes', async () => {
    vi.useFakeTimers();
    try {
      let clock = 5_000;
      const enqueue = vi.fn(async (_fact: unknown) => ({ success: true }));
      const query = vi.fn().mockResolvedValueOnce([acknowledged]).mockResolvedValueOnce([]);
      const { wsClient, pushStatuses } = createStatusWatcher();
      const service = trackerService(
        vi.fn(async () => ({ processed: true })),
        query,
        {
          lifecycleOutbox: { enqueue },
          now: () => clock,
        }
      );
      await service.startTaskInbox(wsClient as never);
      await service.handleAgentTurnProgress({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        isFirstForTurn: false,
      });

      clock = 35_000;
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(enqueue.mock.calls[0]?.[0]).toMatchObject({ expectedUpdatedAt: 2_000 });

      pushStatuses([activeTask({ status: 'acknowledged', updatedAt: 3_000 })]);
      clock = 45_000;
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      expect(enqueue).toHaveBeenCalledTimes(2);
      expect(enqueue.mock.calls[1]?.[0]).toMatchObject({
        expectedStatus: 'acknowledged',
        expectedUpdatedAt: 3_000,
        reason: 'discrepancy',
      });

      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      expect(enqueue).toHaveBeenCalledTimes(2);
      service.stopTaskInbox();
    } finally {
      vi.useRealTimers();
    }
  });

  test('ignores a stale feed snapshot and keeps the newer backend revision token', async () => {
    vi.useFakeTimers();
    try {
      let clock = 5_000;
      const enqueue = vi.fn(async (_fact: unknown) => ({ success: true }));
      const query = vi.fn().mockResolvedValueOnce([acknowledged]).mockResolvedValueOnce([]);
      const { wsClient, pushStatuses } = createStatusWatcher();
      const service = trackerService(
        vi.fn(async () => ({ processed: true })),
        query,
        { lifecycleOutbox: { enqueue }, now: () => clock }
      );
      await service.startTaskInbox(wsClient as never);
      await service.handleAgentTurnProgress({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        isFirstForTurn: false,
      });

      clock = 35_000;
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(enqueue.mock.calls[0]?.[0]).toMatchObject({
        expectedStatus: 'acknowledged',
        expectedUpdatedAt: 2_000,
        reason: 'discrepancy',
      });

      pushStatuses([activeTask({ status: 'pending', updatedAt: 1_000 })]);
      await vi.advanceTimersByTimeAsync(0);
      await Promise.resolve();
      clock = 45_000;
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      expect(enqueue).toHaveBeenCalledTimes(1);
      service.stopTaskInbox();
    } finally {
      vi.useRealTimers();
    }
  });

  test('ignores an older listActive snapshot after a newer feed revision', async () => {
    vi.useFakeTimers();
    try {
      let clock = 5_000;
      const enqueue = vi.fn(async (_fact: unknown) => ({ success: true }));
      const query = vi.fn().mockResolvedValueOnce([acknowledged]).mockResolvedValueOnce([]);
      const { wsClient, pushStatuses } = createStatusWatcher();
      const service = trackerService(
        vi.fn(async () => ({ processed: true })),
        query,
        { lifecycleOutbox: { enqueue }, now: () => clock }
      );
      await service.startTaskInbox(wsClient as never);
      pushStatuses([activeTask({ status: 'acknowledged', updatedAt: 4_000 })]);
      await vi.advanceTimersByTimeAsync(0);
      await Promise.resolve();

      await service.handleAgentTurnProgress({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        isFirstForTurn: false,
      });
      clock = 35_000;
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(enqueue.mock.calls[0]?.[0]).toMatchObject({
        expectedStatus: 'acknowledged',
        expectedUpdatedAt: 4_000,
        reason: 'discrepancy',
      });

      pushStatuses([activeTask({ status: 'acknowledged', updatedAt: 2_000 })]);
      clock = 45_000;
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      expect(enqueue).toHaveBeenCalledTimes(1);
      service.stopTaskInbox();
    } finally {
      vi.useRealTimers();
    }
  });

  test('re-adopting a task from the feed clears evidence and allows a new fact on the next first progress', async () => {
    vi.useFakeTimers();
    try {
      let clock = 5_000;
      const enqueue = vi.fn(async (_fact: unknown) => ({ success: true }));
      const mutation = vi.fn(async (_fn: unknown, _args?: unknown) => ({
        processed: true,
        cleared: true,
        marked: true,
      }));
      const query = vi.fn().mockResolvedValueOnce([acknowledged]).mockResolvedValueOnce([]);
      const { wsClient, pushStatuses } = createStatusWatcher();
      const service = trackerService(mutation, query, {
        lifecycleOutbox: { enqueue },
        now: () => clock,
      });
      await service.startTaskInbox(wsClient as never);
      await service.handleAgentTurnProgress({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        isFirstForTurn: false,
      });
      clock = 35_000;
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      expect(enqueue).toHaveBeenCalledTimes(1);

      // The task leaves the feed, then returns with a new revision as a fresh adoption.
      pushStatuses([]);
      await vi.advanceTimersByTimeAsync(0);
      await Promise.resolve();
      pushStatuses([activeTask({ status: 'acknowledged', updatedAt: 4_000 })]);
      await vi.advanceTimersByTimeAsync(0);
      await Promise.resolve();
      clock = 45_000;
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      expect(enqueue).toHaveBeenCalledTimes(1);

      await service.handleAgentTurnProgress({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        isFirstForTurn: true,
      });
      expect(enqueue).toHaveBeenCalledTimes(2);
      expect(enqueue.mock.calls[1]?.[0]).toMatchObject({
        expectedStatus: 'acknowledged',
        expectedUpdatedAt: 4_000,
        reason: 'turn_progress',
      });
      service.stopTaskInbox();
    } finally {
      vi.useRealTimers();
    }
  });

  test('drops stale evidence without enqueuing an intent', async () => {
    vi.useFakeTimers();
    try {
      let clock = 5_000;
      const enqueue = vi.fn(async () => ({ success: true }));
      const query = vi.fn().mockResolvedValueOnce([acknowledged]).mockResolvedValueOnce([]);
      const { wsClient } = createStatusWatcher();
      const service = trackerService(
        vi.fn(async () => ({ processed: true })),
        query,
        {
          lifecycleOutbox: { enqueue },
          now: () => clock,
        }
      );
      await service.startTaskInbox(wsClient as never);
      await service.handleAgentTurnProgress({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        isFirstForTurn: false,
      });

      clock = 70_000;
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      expect(enqueue).not.toHaveBeenCalled();

      clock = 100_000;
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      expect(enqueue).not.toHaveBeenCalled();
      service.stopTaskInbox();
    } finally {
      vi.useRealTimers();
    }
  });

  test('does not enqueue without backend status or after a snapshot removes the task', async () => {
    vi.useFakeTimers();
    try {
      let clock = 5_000;
      const enqueue = vi.fn(async () => ({ success: true }));
      const missingStatusService = trackerService(
        vi.fn(async () => ({ processed: true })),
        vi.fn(async () => []),
        { lifecycleOutbox: { enqueue }, now: () => clock }
      );
      await missingStatusService.startTaskInbox();
      await missingStatusService.handleAgentTurnProgress({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        isFirstForTurn: false,
      });
      clock = 35_000;
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      expect(enqueue).not.toHaveBeenCalled();
      missingStatusService.stopTaskInbox();

      clock = 5_000;
      const query = vi.fn().mockResolvedValueOnce([acknowledged]).mockResolvedValueOnce([]);
      const { wsClient, pushStatuses } = createStatusWatcher();
      const removedService = trackerService(
        vi.fn(async () => ({ processed: true })),
        query,
        {
          lifecycleOutbox: { enqueue },
          now: () => clock,
        }
      );
      await removedService.startTaskInbox(wsClient as never);
      await removedService.handleAgentTurnProgress({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        isFirstForTurn: false,
      });
      pushStatuses([]);
      clock = 35_000;
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      expect(enqueue).not.toHaveBeenCalled();
      removedService.stopTaskInbox();
    } finally {
      vi.useRealTimers();
    }
  });

  test('a task leaving the feed removes backend status and work evidence', async () => {
    vi.useFakeTimers();
    try {
      let clock = 5_000;
      const enqueue = vi.fn(async () => ({ success: true }));
      const mutation = vi.fn(async () => ({ processed: true, cleared: true, marked: true }));
      const query = vi.fn().mockResolvedValueOnce([acknowledged]).mockResolvedValueOnce([]);
      const { wsClient, pushStatuses } = createStatusWatcher();
      const service = trackerService(mutation, query, {
        lifecycleOutbox: { enqueue },
        now: () => clock,
      });
      await service.startTaskInbox(wsClient as never);
      await service.handleAgentTurnProgress({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        isFirstForTurn: false,
      });

      pushStatuses([]);
      await vi.advanceTimersByTimeAsync(0);
      await Promise.resolve();

      clock = 35_000;
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      expect(enqueue).not.toHaveBeenCalled();
      service.stopTaskInbox();
    } finally {
      vi.useRealTimers();
    }
  });

  test('first progress with backend in_progress enqueues no fact and marks receipt and clear once', async () => {
    vi.useFakeTimers();
    try {
      let clock = 5_000;
      const inProgress = activeTask({ status: 'in_progress', updatedAt: 2_000 });
      const enqueue = vi.fn(async (_fact: unknown) => ({ success: true }));
      const mutation = vi.fn(async (_fn: unknown, _args?: unknown) => ({
        released: false,
        status: 'in_progress',
        updatedAt: 2_000,
        processed: true,
        marked: true,
        cleared: true,
      }));
      const query = vi
        .fn()
        .mockResolvedValueOnce([inProgress])
        .mockResolvedValueOnce([inProgress])
        .mockResolvedValueOnce([]);
      const service = trackerService(mutation, query, {
        lifecycleOutbox: { enqueue },
        now: () => clock,
      });
      await service.startTaskInbox();
      mutation.mockClear();

      await service.handleAgentTurnProgress({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        isFirstForTurn: true,
      });
      await service.handleAgentTurnProgress({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        isFirstForTurn: false,
      });

      expect(enqueue).not.toHaveBeenCalled();
      expect(mutation.mock.calls.map(([fn]) => getFunctionName(fn as never))).toEqual([
        getFunctionName(api.taskDeliveryReceipts.markStarted as never),
        getFunctionName(api.daemon.taskStatus.clearDeliveryFailure as never),
      ]);

      clock = 40_000;
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      expect(enqueue).not.toHaveBeenCalled();
      service.stopTaskInbox();
    } finally {
      vi.useRealTimers();
    }
  });

  test('does not optimistically mark local task state in_progress on enqueue success', async () => {
    const enqueue = vi.fn(async (_fact: unknown) => ({ success: true }));
    const mutation = vi.fn(async (_fn: unknown, _args?: unknown) => ({
      processed: true,
      marked: true,
      cleared: true,
    }));
    const query = vi
      .fn()
      .mockResolvedValueOnce([acknowledged])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const service = trackerService(mutation, query, {
      lifecycleOutbox: { enqueue },
      now: () => 5_000,
    });
    await service.startTaskInbox();
    setLocalTasks(service, [{ ...acknowledged, status: 'pending' }]);

    await service.handleAgentTurnProgress({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
    });

    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(service.listTasksForRole('room-1', 'builder')).toMatchObject([
      { taskId: 'task-1', status: 'pending' },
    ]);
    service.stopTaskInbox();
  });

  async function startAcknowledgedWithEvidence(args: {
    clock: { value: number };
    enqueue: (fact: unknown) => Promise<unknown>;
    mutation?: ReturnType<typeof vi.fn>;
  }) {
    const query = vi.fn().mockResolvedValueOnce([acknowledged]);
    const { wsClient } = createStatusWatcher();
    const service = trackerService(
      args.mutation ?? vi.fn(async () => ({ processed: true, marked: true, cleared: true })),
      query,
      { lifecycleOutbox: { enqueue: args.enqueue }, now: () => args.clock.value }
    );
    await service.startTaskInbox(wsClient as never);
    await service.handleAgentTurnProgress({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      isFirstForTurn: false,
    });
    return service;
  }

  test('release clears work evidence and allows a new fact on later progress', async () => {
    vi.useFakeTimers();
    let service: ReturnType<typeof createTaskService> | undefined;
    try {
      const clock = { value: 5_000 };
      const enqueue = vi.fn(async (_fact: unknown) => ({ success: true }));
      const mutation = vi.fn(async (_fn: unknown, _args?: unknown) => ({
        released: true,
        status: 'pending',
        updatedAt: 3_000,
        processed: true,
        marked: true,
        cleared: true,
      }));
      service = await startAcknowledgedWithEvidence({ clock, enqueue, mutation });

      clock.value = 10_000;
      await service.releaseTaskAfterTurnFailure({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      });

      clock.value = 45_000;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(enqueue).not.toHaveBeenCalled();

      clock.value = 50_000;
      await service.handleAgentTurnProgress({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        isFirstForTurn: true,
      });

      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(enqueue.mock.calls[0]?.[0]).toMatchObject({
        kind: 'task_read',
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        expectedStatus: 'pending',
        expectedUpdatedAt: 3_000,
        reason: 'turn_progress',
        emittedAt: 50_000,
      });
    } finally {
      service?.stopTaskInbox();
      vi.useRealTimers();
    }
  });

  test('recordHandoffOutcome clears work evidence for the handed-off task', async () => {
    vi.useFakeTimers();
    let service: ReturnType<typeof createTaskService> | undefined;
    try {
      const clock = { value: 5_000 };
      const enqueue = vi.fn(async (_fact: unknown) => ({ success: true }));
      service = await startAcknowledgedWithEvidence({ clock, enqueue });

      await service.recordHandoffOutcome({
        chatroomId: 'room-1',
        role: 'builder',
        targetRole: 'planner',
        taskIds: ['task-1'],
      });

      clock.value = 45_000;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(enqueue).not.toHaveBeenCalled();
    } finally {
      service?.stopTaskInbox();
      vi.useRealTimers();
    }
  });

  test('forgetStaleTask clears work evidence for the removed task', async () => {
    vi.useFakeTimers();
    let service: ReturnType<typeof createTaskService> | undefined;
    try {
      const clock = { value: 5_000 };
      const enqueue = vi.fn(async (_fact: unknown) => ({ success: true }));
      service = await startAcknowledgedWithEvidence({ clock, enqueue });

      service.forgetStaleTask({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      });

      clock.value = 45_000;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(enqueue).not.toHaveBeenCalled();
    } finally {
      service?.stopTaskInbox();
      vi.useRealTimers();
    }
  });

  test('stopTaskInbox clears work evidence and enqueues no fact after the threshold', async () => {
    vi.useFakeTimers();
    let service: ReturnType<typeof createTaskService> | undefined;
    try {
      const clock = { value: 5_000 };
      const enqueue = vi.fn(async (_fact: unknown) => ({ success: true }));
      service = await startAcknowledgedWithEvidence({ clock, enqueue });

      service.stopTaskInbox();
      service = undefined;

      clock.value = 45_000;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(enqueue).not.toHaveBeenCalled();
    } finally {
      service?.stopTaskInbox();
      vi.useRealTimers();
    }
  });
});

describe('TaskService delivery snapshot eviction', () => {
  function snapshotFor(taskId: string) {
    return {
      task: {
        taskId,
        chatroomId: 'room-1',
        status: 'pending' as const,
        assignedTo: 'builder',
        updatedAt: 1,
        createdAt: 1,
        agentConfig: { role: 'builder', machineId: 'machine-1' },
        taskContent: `task ${taskId}`,
      },
      prompt: { fullCliOutput: 'STAGED PROMPT' },
      stagedAt: Date.now(),
    };
  }

  test('forgetStaleTask evicts the task snapshot and debugState reports snapshot stats', async () => {
    const snapshots = createInMemoryTaskDeliverySnapshotStore();
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      snapshots,
      lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
      backend: { mutation: vi.fn(), query: vi.fn().mockResolvedValue([]) },
    } as never);
    const key = { chatroomId: 'room-1', role: 'builder', taskId: 'task-stale' };
    snapshots.put({ ...key, snapshot: snapshotFor('task-stale') });

    service.forgetStaleTask(key);

    expect(snapshots.get(key)).toBeUndefined();
    expect(service.debugState('room-1').deliverySnapshots).toMatchObject({
      evictions: 1,
      size: 0,
    });
    service.stopTaskInbox();
  });

  test('a task leaving the feed evicts the task snapshot', async () => {
    const snapshots = createInMemoryTaskDeliverySnapshotStore();
    const feedTask = activeTask({
      taskId: 'task-deleted',
      status: 'pending',
      updatedAt: 1_000,
      createdAt: 1_000,
    });
    const key = { chatroomId: 'room-1', role: 'builder', taskId: 'task-deleted' };
    let onFeed: ((rows: readonly unknown[]) => void) | undefined;
    const wsClient = {
      onUpdate: vi.fn((_fn, _args, callback) => {
        onFeed = callback as typeof onFeed;
        return () => {};
      }),
    };
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      snapshots,
      lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
      backend: {
        mutation: vi.fn().mockResolvedValue({ processed: true, cleared: true }),
        query: vi.fn().mockResolvedValueOnce([feedTask]).mockResolvedValue([]),
      },
    } as never);
    await service.startTaskInbox(wsClient as never);
    snapshots.put({ ...key, snapshot: snapshotFor('task-deleted') });

    onFeed?.([]);

    await vi.waitFor(() => expect(snapshots.peek(key)).toBeUndefined());
    expect(service.debugState('room-1').deliverySnapshots).toMatchObject({
      evictions: 1,
      size: 0,
    });
    service.stopTaskInbox();
  });

  test('a feed update with a newer revision evicts the task snapshot', async () => {
    const snapshots = createInMemoryTaskDeliverySnapshotStore();
    const feedTask = activeTask({
      taskId: 'task-revised',
      status: 'pending',
      updatedAt: 1_000,
      createdAt: 1_000,
    });
    const key = { chatroomId: 'room-1', role: 'builder', taskId: 'task-revised' };
    let onFeed: ((rows: readonly unknown[]) => void) | undefined;
    const wsClient = {
      onUpdate: vi.fn((_fn, _args, callback) => {
        onFeed = callback as typeof onFeed;
        return () => {};
      }),
    };
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      snapshots,
      lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
      backend: {
        mutation: vi.fn().mockResolvedValue({ processed: true, cleared: true }),
        query: vi.fn().mockResolvedValueOnce([feedTask]).mockResolvedValue([]),
      },
    } as never);
    await service.startTaskInbox(wsClient as never);
    snapshots.put({ ...key, snapshot: snapshotFor('task-revised') });

    onFeed?.([{ ...feedTask, updatedAt: 5_000 }]);

    await vi.waitFor(() => expect(snapshots.peek(key)).toBeUndefined());
    expect(service.debugState('room-1').deliverySnapshots).toMatchObject({
      evictions: 1,
      size: 0,
    });
    service.stopTaskInbox();
  });
});
describe('TaskService.notifyHandoffCommitted', () => {
  test('emits a handoff-committed notification with the staged task and no backend calls', async () => {
    const query = vi.fn(async () => []);
    const mutation = vi.fn(async () => undefined);
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
      backend: { mutation, query } as never,
    });
    const notifications: unknown[] = [];
    service.subscribe((notification) => {
      notifications.push(notification);
      if (notification.kind === 'handoff-committed') {
        return { deliveredTaskIds: [notification.task.taskId] };
      }
    });
    const task = activeTask({ taskId: 'task-handoff', status: 'pending' });

    const outcome = await service.notifyHandoffCommitted({ task });

    expect(notifications).toEqual([{ kind: 'handoff-committed', task }]);
    expect(outcome).toEqual({ status: 'delivered', deliveredTaskIds: ['task-handoff'] });
    expect(mutation).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
    service.stopTaskInbox();
  });

  test('returns the listener skip reason when the local wake does not deliver', async () => {
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
      backend: { mutation: vi.fn(), query: vi.fn(async () => []) } as never,
    });
    service.subscribe(() => ({ skipReason: 'role_not_active' }));

    const outcome = await service.notifyHandoffCommitted({
      task: activeTask({ taskId: 'task-skipped', status: 'pending' }),
    });

    expect(outcome).toEqual({ status: 'skipped', reason: 'role_not_active' });
    service.stopTaskInbox();
  });

  test('returns skipped when a listener resolves without delivering the task', async () => {
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
      backend: { mutation: vi.fn(), query: vi.fn(async () => []) } as never,
    });
    service.subscribe(() => ({ deliveredTaskIds: ['other-task'] }));

    const outcome = await service.notifyHandoffCommitted({
      task: activeTask({ taskId: 'task-not-delivered', status: 'pending' }),
    });

    expect(outcome).toEqual({ status: 'skipped', reason: 'not_delivered' });
    service.stopTaskInbox();
  });

  test('does not notify listeners after stopTaskInbox', async () => {
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
      backend: { mutation: vi.fn(), query: vi.fn(async () => []) } as never,
    });
    const listener = vi.fn();
    service.subscribe(listener);
    service.stopTaskInbox();

    const outcome = await service.notifyHandoffCommitted({
      task: activeTask({ taskId: 'task-after-stop', status: 'pending' }),
    });

    expect(listener).not.toHaveBeenCalled();
    expect(outcome).toEqual({ status: 'skipped', reason: 'inbox_stopped' });
  });
});

describe('TaskService.clearRoleDeliveryState', () => {
  const ZERO_COUNTS = {
    turnFailureCounts: 0,
    uncoveredLadder: 0,
    redeliveryExhaustedKeys: 0,
    retryWarnings: 0,
    warningProbed: 0,
    pendingTurnFailureReleases: 0,
    backendTaskStatuses: 0,
    workEvidence: 0,
    taskReadIntentTokens: 0,
    feedRoleSignatures: 0,
    pendingTaskReconciliationTimers: 0,
    stagedSnapshots: 0,
  };

  function seededService() {
    const snapshots = createInMemoryTaskDeliverySnapshotStore();
    const mutation = vi.fn(async () => ({
      cleared: true,
      recorded: true,
      marked: true,
      processed: true,
      released: true,
      status: 'pending',
      updatedAt: 3000,
    }));
    const query = vi.fn(async () => [
      activeTask({
        taskId: 'task-planner',
        assignedTo: 'planner',
        agentConfig: { role: 'planner', machineId: 'machine-1' },
        status: 'pending',
      }),
      activeTask({
        taskId: 'task-builder',
        assignedTo: 'builder',
        agentConfig: { role: 'builder', machineId: 'machine-1' },
        status: 'pending',
      }),
    ]);
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      snapshots,
      lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
      backend: { mutation, query } as never,
    });
    return { service, snapshots };
  }

  async function seedRole(
    service: ReturnType<typeof createTaskService>,
    snapshots: ReturnType<typeof createInMemoryTaskDeliverySnapshotStore>,
    role: string,
    taskId: string
  ) {
    await parkUncoveredTurn(service, { chatroomId: 'room-1', role, taskId: `${taskId}-ladder` });
    for (let attempt = 0; attempt < 4; attempt++) {
      await service.recordTurnFailure({ chatroomId: 'room-1', role, taskId });
    }
    service.markTurnFailureReleasePending({ chatroomId: 'room-1', role, taskId });
    await service.handleAgentTurnProgress({
      chatroomId: 'room-1',
      role,
      taskId,
      isFirstForTurn: true,
    });
    snapshots.put({
      chatroomId: 'room-1',
      role,
      taskId,
      snapshot: {
        task: {
          ...activeTask({
            taskId,
            status: 'pending',
            assignedTo: role,
            agentConfig: { role, machineId: 'machine-1' },
          }),
          taskContent: 'x',
        },
        prompt: { fullCliOutput: 'prompt' },
        stagedAt: 1,
      } as never,
    });
  }

  test('explicit clear resets every role-scoped holder for the role and leaves the other role intact', async () => {
    const { service, snapshots } = seededService();
    await service.startTaskInbox();
    await seedRole(service, snapshots, 'planner', 'task-planner');
    await seedRole(service, snapshots, 'builder', 'task-builder');

    const before = service.debugState('room-1').roleScopedCounts;
    expect(before.planner).toEqual({
      turnFailureCounts: 1,
      uncoveredLadder: 1,
      redeliveryExhaustedKeys: 1,
      retryWarnings: 1,
      warningProbed: 1,
      pendingTurnFailureReleases: 1,
      backendTaskStatuses: 1,
      workEvidence: 1,
      taskReadIntentTokens: 1,
      feedRoleSignatures: 1,
      pendingTaskReconciliationTimers: 1,
      stagedSnapshots: 1,
    });
    expect(before.builder).toEqual(before.planner);
    expect(snapshots.countForRole({ chatroomId: 'room-1', role: 'planner' })).toBe(1);

    service.clearRoleDeliveryState({ chatroomId: 'room-1', role: 'planner', mode: 'explicit' });

    const after = service.debugState('room-1').roleScopedCounts;
    expect(after.planner).toEqual(ZERO_COUNTS);
    expect(after.builder).toEqual(before.builder);
    expect(snapshots.countForRole({ chatroomId: 'room-1', role: 'planner' })).toBe(0);
    expect(snapshots.countForRole({ chatroomId: 'room-1', role: 'builder' })).toBe(1);
    expect(
      service.isRedeliveryExhausted({
        chatroomId: 'room-1',
        role: 'planner',
        taskId: 'task-planner-ladder',
      })
    ).toBe(false);
    expect(
      service.isRedeliveryExhausted({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-builder-ladder',
      })
    ).toBe(true);
    service.stopTaskInbox();
  });

  test('automatic clear keeps the redelivery ladder and clears transient state', async () => {
    const { service, snapshots } = seededService();
    await service.startTaskInbox();
    await seedRole(service, snapshots, 'planner', 'task-planner');

    service.clearRoleDeliveryState({ chatroomId: 'room-1', role: 'planner', mode: 'automatic' });

    const after = service.debugState('room-1').roleScopedCounts.planner;
    expect(after).toMatchObject({
      turnFailureCounts: 1,
      uncoveredLadder: 1,
      redeliveryExhaustedKeys: 1,
      retryWarnings: 1,
      warningProbed: 1,
      pendingTurnFailureReleases: 1,
      backendTaskStatuses: 0,
      workEvidence: 0,
      taskReadIntentTokens: 0,
      pendingTaskReconciliationTimers: 0,
      stagedSnapshots: 0,
    });
    expect(
      service.isRedeliveryExhausted({
        chatroomId: 'room-1',
        role: 'planner',
        taskId: 'task-planner-ladder',
      })
    ).toBe(true);
    expect(snapshots.countForRole({ chatroomId: 'room-1', role: 'planner' })).toBe(0);
    service.stopTaskInbox();
  });
});

describe('TaskService.rehydrateRoleTasks', () => {
  function rehydrateService(
    query: (fn: unknown, args: Record<string, unknown>) => Promise<unknown>
  ) {
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
      backend: { mutation: vi.fn(async () => ({ processed: true })), query },
    });
    return service;
  }

  function setLocalTasks(
    service: ReturnType<typeof createTaskService>,
    tasks: readonly unknown[]
  ): void {
    (service.taskInboxState as unknown as { replace(tasks: readonly unknown[]): void }).replace(
      tasks
    );
  }

  test('replaces the role entries from the scoped backend feed and keeps other roles', async () => {
    const query = vi.fn(async () => [
      activeTask({ taskId: 'task-pending', status: 'pending', updatedAt: 3_000 }),
      activeTask({ taskId: 'task-ack', status: 'acknowledged', updatedAt: 3_100 }),
      activeTask({
        taskId: 'task-other-role',
        assignedTo: 'planner',
        agentConfig: { role: 'planner', machineId: 'machine-1' },
      }),
    ]);
    const service = rehydrateService(query);
    setLocalTasks(service, [
      activeTask({ taskId: 'task-stale', status: 'pending', updatedAt: 2_000 }),
      activeTask({
        taskId: 'task-planner',
        assignedTo: 'planner',
        agentConfig: { role: 'planner', machineId: 'machine-1' },
      }),
    ]);

    const statuses = await service.rehydrateRoleTasks({ chatroomId: 'room-1', role: 'Builder' });

    expect(query).toHaveBeenCalledWith(api.daemon.taskStatus.listActive, {
      sessionId: 'session-1',
      machineId: 'machine-1',
      chatroomId: 'room-1',
      role: 'Builder',
    });
    // The return value is the role's snapshot, not the unscoped feed.
    expect(statuses.map((task) => task.taskId)).toEqual(['task-pending', 'task-ack']);
    expect(service.listTasksForRole('room-1', 'builder')).toMatchObject([
      { taskId: 'task-pending', status: 'pending', updatedAt: 3_000 },
      { taskId: 'task-ack', status: 'acknowledged', updatedAt: 3_100 },
    ]);
    expect(service.listTasksForRole('room-1', 'planner')).toMatchObject([
      { taskId: 'task-planner' },
    ]);
    expect(
      (
        service.taskInboxState as unknown as {
          upsert(tasks: readonly unknown[]): string;
        }
      ).upsert([activeTask({ taskId: 'task-stale', status: 'pending', updatedAt: 2_000 })])
    ).toBe('tombstoned');
    expect(
      service.debugState('room-1').roleScopedCounts.builder?.pendingTaskReconciliationTimers
    ).toBe(2);
    service.stopTaskInbox();
  });

  test('an empty feed clears the role entries and leaves other roles intact', async () => {
    const service = rehydrateService(vi.fn(async () => []));
    setLocalTasks(service, [
      activeTask({ taskId: 'task-builder', status: 'pending', updatedAt: 2_000 }),
      activeTask({
        taskId: 'task-planner',
        assignedTo: 'planner',
        agentConfig: { role: 'planner', machineId: 'machine-1' },
      }),
    ]);

    await expect(
      service.rehydrateRoleTasks({ chatroomId: 'room-1', role: 'builder' })
    ).resolves.toEqual([]);

    expect(service.listTasksForRole('room-1', 'builder')).toEqual([]);
    expect(service.listTasksForRole('room-1', 'planner')).toMatchObject([
      { taskId: 'task-planner' },
    ]);
    service.stopTaskInbox();
  });

  test('propagates a feed failure without clearing the role entries', async () => {
    const query = vi.fn(async () => {
      throw new Error('backend unavailable');
    });
    const service = rehydrateService(query);
    setLocalTasks(service, [
      activeTask({ taskId: 'task-builder', status: 'pending', updatedAt: 2_000 }),
    ]);

    await expect(
      service.rehydrateRoleTasks({ chatroomId: 'room-1', role: 'builder' })
    ).rejects.toThrow('backend unavailable');

    expect(service.listTasksForRole('room-1', 'builder')).toMatchObject([
      { taskId: 'task-builder', status: 'pending' },
    ]);
    service.stopTaskInbox();
  });
});

describe('TaskService.clearRoleHandoff', () => {
  test('deletes one role handoff row and keeps other roles', async () => {
    const handoffRepository = createInMemoryTaskHandoffRepository();
    const { service } = recoveryService({ statuses: [], handoffRepository });
    await handoffRepository.record({
      chatroomId: 'room-1',
      role: 'Builder',
      taskIds: ['task-1'],
      targetRole: 'planner',
      handedOffAt: 1,
    });
    await handoffRepository.record({
      chatroomId: 'room-1',
      role: 'planner',
      taskIds: ['task-2'],
      targetRole: 'user',
      handedOffAt: 1,
    });

    await service.clearRoleHandoff({ chatroomId: 'room-1', role: 'BUILDER' });

    await expect(service.getLatestHandoff('room-1', 'builder')).resolves.toBeNull();
    await expect(service.getLatestHandoff('room-1', 'planner')).resolves.toEqual({
      chatroomId: 'room-1',
      role: 'planner',
      taskIds: ['task-2'],
      targetRole: 'user',
      handedOffAt: 1,
    });
    service.stopTaskInbox();
  });
});

describe('TaskService.listChatroomHandoffs', () => {
  test('lists only one chatroom handoff rows ordered by role', async () => {
    const handoffRepository = createInMemoryTaskHandoffRepository();
    const { service } = recoveryService({ statuses: [], handoffRepository });
    await handoffRepository.record({
      chatroomId: 'room-1',
      role: 'Planner',
      taskIds: ['task-1'],
      targetRole: 'builder',
      handedOffAt: 1,
    });
    await handoffRepository.record({
      chatroomId: 'room-1',
      role: 'Builder',
      taskIds: ['task-2'],
      targetRole: 'user',
      handedOffAt: 2,
    });
    await handoffRepository.record({
      chatroomId: 'room-2',
      role: 'Planner',
      taskIds: ['task-3'],
      targetRole: 'builder',
      handedOffAt: 3,
    });

    await expect(service.listChatroomHandoffs('room-1')).resolves.toEqual([
      {
        chatroomId: 'room-1',
        role: 'builder',
        taskIds: ['task-2'],
        targetRole: 'user',
        handedOffAt: 2,
      },
      {
        chatroomId: 'room-1',
        role: 'planner',
        taskIds: ['task-1'],
        targetRole: 'builder',
        handedOffAt: 1,
      },
    ]);
    service.stopTaskInbox();
  });
});
