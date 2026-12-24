import { TASK_MIRROR_RECONCILE_INTERVAL_MS } from '@workspace/backend/config/reliability.js';
import { getFunctionName } from 'convex/server';
import { describe, expect, test, vi } from 'vitest';

import { createTaskService } from './task-service.js';
import { createTaskChangeFeed } from './test-fixtures/task-change-feed.js';
import { api } from '../../../../api.js';
import { TaskAssigneeType, type AssignedTask } from '../../../domain/entities/assigned-task.js';
import type { TaskProjectionApplyResult } from '../../../domain/entities/task-projection.js';
import {
  createInMemoryTaskStateRepository,
  type TaskStateRepository,
} from '../../../infrastructure/inbox/task-state-repository.js';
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

const PROJECTION_ENDPOINT = getFunctionName(api.daemon.taskProjection.apply);
const COMPLETE_MUTATION = getFunctionName(api.tasks.completeTaskById);
const PROMOTE_MUTATION = getFunctionName(api.tasks.promoteNextTaskForDaemon);

/** Backend double that records projection facts and accepts every fact. */
function projectionBackend(
  promoteResponse: () => Promise<unknown> = async () => ({
    promoted: true,
    reason: 'success',
    taskId: 'promoted-task',
  }),
  options: {
    applyError?: Error | undefined;
    applyResult?: TaskProjectionApplyResult | undefined;
  } = {}
) {
  const facts: Record<string, unknown>[] = [];
  const promotionCalls: Record<string, unknown>[] = [];
  const callOrder: string[] = [];
  const mutation = vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
    if (getFunctionName(fn as never) === PROJECTION_ENDPOINT) {
      if (options.applyError) {
        callOrder.push('apply_failed');
        throw options.applyError;
      }
      callOrder.push('apply');
      const batch = (args.facts as Record<string, unknown>[]) ?? [];
      facts.push(...batch);
      return { results: batch.map(() => options.applyResult ?? 'applied') };
    }
    if (getFunctionName(fn as never) === PROMOTE_MUTATION) {
      callOrder.push('promote');
      promotionCalls.push(args);
      return await promoteResponse();
    }
    return { cleared: true, recorded: true, marked: true, processed: true };
  });
  return { mutation, facts, promotionCalls, callOrder };
}

function recoveryService(
  {
    statuses,
    query = vi.fn(async () => []),
    handoffRepository = createInMemoryTaskHandoffRepository(),
    seedStore = true,
    wrapRepository,
    now,
    applyResult,
  }: {
    statuses: readonly ReturnType<typeof activeTask>[];
    query?: ReturnType<typeof vi.fn>;
    handoffRepository?:
      ReturnType<typeof createInMemoryTaskHandoffRepository> | Record<string, unknown>;
    seedStore?: boolean;
    wrapRepository?: (repository: TaskStateRepository) => TaskStateRepository;
    now?: () => number;
    applyResult?: TaskProjectionApplyResult;
  } = { statuses: [] }
) {
  const baseRepository = createInMemoryTaskStateRepository();
  if (seedStore) {
    for (const status of statuses) baseRepository.upsert(status);
  }
  const taskStateRepository = wrapRepository ? wrapRepository(baseRepository) : baseRepository;
  const { mutation, facts, promotionCalls } = projectionBackend(
    undefined,
    applyResult === undefined ? {} : { applyResult }
  );
  const service = createTaskService({
    sessionId: 'session-1',
    machineId: 'machine-1',
    convexUrl: 'http://test:3210',
    configurationService: { get: () => undefined } as never,
    handoffRepository: handoffRepository as never,
    taskStateRepository,
    backend: { mutation: mutation as never, query: query as never },
    ...(now ? { now } : {}),
  });
  return {
    service,
    mutation,
    query,
    handoffRepository,
    facts,
    promotionCalls,
    repository: taskStateRepository,
  };
}

describe('TaskService.recoverInFlightTasks', () => {
  test('reads the stored prefix scoped to the recovered chatroom and role', async () => {
    const { service, query, facts } = recoveryService({
      statuses: [
        activeTask({ taskId: 'task-1' }),
        activeTask({ taskId: 'task-other-room', chatroomId: 'room-2' }),
      ],
    });

    await expect(
      service.recoverInFlightTasks({ chatroomId: 'room-1', role: 'Builder', mode: 'explicit' })
    ).resolves.toEqual({ released: 1, skipped: 0 });

    expect(query).not.toHaveBeenCalled();
    expect(service.listTasksForRole('room-1', 'builder')).toMatchObject([
      { taskId: 'task-1', status: 'pending' },
    ]);
    expect(service.taskInboxState.listForRole('room-2', 'builder')).toMatchObject([
      { taskId: 'task-other-room', status: 'in_progress' },
    ]);
    await service.flushTaskProjections();
    expect(facts).toEqual([
      expect.objectContaining({
        machineId: 'machine-1',
        taskId: 'task-1',
        status: 'pending',
        assignedTo: 'builder',
      }),
    ]);
    service.stopTaskInbox();
  });

  test('releases acknowledged and in-progress tasks in the local store without a backend read', async () => {
    const statuses = [
      activeTask({ taskId: 'acknowledged', status: 'acknowledged' }),
      activeTask({ taskId: 'in-progress', status: 'in_progress' }),
    ];
    const { service, query, mutation, facts } = recoveryService({ statuses });

    await expect(service.recoverInFlightTasks({ mode: 'automatic' })).resolves.toEqual({
      released: 2,
      skipped: 0,
    });

    expect(query).not.toHaveBeenCalled();
    expect(
      service
        .listAllTasks()
        .map((task) => `${task.taskId}:${task.status}`)
        .sort()
    ).toEqual(['acknowledged:pending', 'in-progress:pending']);
    await service.flushTaskProjections();
    expect(facts.map((fact) => `${String(fact.taskId)}:${String(fact.status)}`).sort()).toEqual([
      'acknowledged:pending',
      'in-progress:pending',
    ]);
    expect(
      mutation.mock.calls.every(([fn]) => getFunctionName(fn as never) === PROJECTION_ENDPOINT)
    ).toBe(true);
    service.stopTaskInbox();
  });

  test('filters statuses outside the machine, selected room, selected role, and in-flight states', async () => {
    const { service, mutation, facts } = recoveryService({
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
    ).resolves.toEqual({ released: 1, skipped: 4 });
    await service.flushTaskProjections();
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ taskId: 'selected', status: 'pending' });
    expect(
      mutation.mock.calls.every(([fn]) => getFunctionName(fn as never) === PROJECTION_ENDPOINT)
    ).toBe(true);
    service.stopTaskInbox();
  });

  test('automatic mode skips latest-handoff coverage and exhausted tasks', async () => {
    const repository = {
      getLatest: vi.fn(async () => ({ taskIds: ['covered'] })),
      close: vi.fn(),
      record: vi.fn(),
    };
    const { service, facts } = recoveryService({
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
    await service.flushTaskProjections();
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ taskId: 'eligible', status: 'pending' });
    expect(
      service.taskInboxState
        .listForRole('room-1', 'builder')
        .map((task) => `${task.taskId}:${task.status}`)
        .sort()
    ).toEqual(['covered:in_progress', 'eligible:pending', 'exhausted:in_progress']);
    service.stopTaskInbox();
  });

  test('explicit mode overrides handoff coverage and clears role redelivery tracking', async () => {
    const repository = {
      getLatest: vi.fn(async () => ({ taskIds: ['covered'] })),
      close: vi.fn(),
      record: vi.fn(),
    };
    const { service, facts } = recoveryService({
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
    await service.flushTaskProjections();
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ taskId: 'covered', status: 'pending' });
    service.stopTaskInbox();
  });

  test('a release revision is newer than the local row and drives the pending projection', async () => {
    const { service, facts } = recoveryService({
      statuses: [activeTask({ status: 'in_progress', updatedAt: 4_000 })],
      now: () => 1_000,
    });

    await service.recoverInFlightTasks({ chatroomId: 'room-1', role: 'builder', mode: 'explicit' });

    expect(service.listTasksForRole('room-1', 'builder')).toMatchObject([
      { taskId: 'task-1', status: 'pending', updatedAt: 4_001 },
    ]);
    await service.flushTaskProjections();
    expect(facts[0]).toMatchObject({
      taskId: 'task-1',
      status: 'pending',
      occurredAt: 4_001,
      assignedTo: 'builder',
    });
    service.stopTaskInbox();
  });

  test('a release failure rejects and the retry releases the stored task', async () => {
    let fail = true;
    const { service, query, mutation, facts } = recoveryService({
      statuses: [activeTask()],
      wrapRepository: (repository) => ({
        ...repository,
        releaseTaskLocally: (input) => {
          if (fail) {
            fail = false;
            throw new Error('release failed');
          }
          return repository.releaseTaskLocally(input);
        },
      }),
    });

    await expect(service.recoverInFlightTasks({ mode: 'automatic' })).rejects.toThrow(
      'release failed'
    );
    await expect(service.recoverInFlightTasks({ mode: 'automatic' })).resolves.toEqual({
      released: 1,
      skipped: 0,
    });
    expect(query).not.toHaveBeenCalled();
    await service.flushTaskProjections();
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ taskId: 'task-1', status: 'pending' });
    expect(
      mutation.mock.calls.every(([fn]) => getFunctionName(fn as never) === PROJECTION_ENDPOINT)
    ).toBe(true);
    service.stopTaskInbox();
  });

  test('partial release failure rejects and retry skips the task already released in the store', async () => {
    let failed = false;
    const statuses = [activeTask({ taskId: 'first' }), activeTask({ taskId: 'second' })];
    const { service, query, mutation, facts } = recoveryService({
      statuses,
      wrapRepository: (repository) => ({
        ...repository,
        releaseTaskLocally: (input) => {
          if (input.taskId === 'second' && !failed) {
            failed = true;
            throw new Error('release failed');
          }
          return repository.releaseTaskLocally(input);
        },
      }),
    });

    await expect(service.recoverInFlightTasks({ mode: 'automatic' })).rejects.toThrow(
      'release failed'
    );
    await expect(service.recoverInFlightTasks({ mode: 'automatic' })).resolves.toEqual({
      released: 1,
      skipped: 1,
    });
    expect(query).not.toHaveBeenCalled();
    await service.flushTaskProjections();
    expect(facts.map((fact) => fact.taskId).sort()).toEqual(['first', 'second']);
    expect(
      mutation.mock.calls.every(([fn]) => getFunctionName(fn as never) === PROJECTION_ENDPOINT)
    ).toBe(true);
    service.stopTaskInbox();
  });
});

describe('TaskService.releaseTaskAfterTurnFailure', () => {
  function releaseService(options: { now?: () => number } = {}) {
    const repository = createInMemoryTaskStateRepository();
    repository.upsert(activeTask());
    const { mutation, facts } = projectionBackend();
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      taskStateRepository: repository,
      backend: { mutation: mutation as never, query: vi.fn(async () => []) as never },
      ...(options.now ? { now: options.now } : {}),
    });
    return { service, mutation, facts };
  }

  test('releases a failed turn locally, keeps attempt metadata, and projects pending once', async () => {
    const { service, facts } = releaseService({ now: () => 9_000 });
    const args = { chatroomId: 'room-1', role: 'builder', taskId: 'task-1' };
    await service.recordTurnFailure(args);
    await service.recordTurnFailure(args);

    await expect(service.releaseTaskAfterTurnFailure(args)).resolves.toEqual({
      released: true,
      status: 'pending',
      updatedAt: 9_000,
    });

    expect(service.listTasksForRole('room-1', 'builder')).toMatchObject([
      { taskId: 'task-1', status: 'pending', updatedAt: 9_000 },
    ]);
    await service.flushTaskProjections();
    expect(facts).toEqual([
      expect.objectContaining({
        machineId: 'machine-1',
        taskId: 'task-1',
        status: 'pending',
        occurredAt: 9_000,
        assignedTo: 'builder',
      }),
    ]);
    expect(facts[0]).not.toHaveProperty('acknowledgedAt');
    expect(facts[0]).not.toHaveProperty('startedAt');
    // The durable attempt counter survives the release.
    await expect(service.recordTurnFailure(args)).resolves.toEqual({ attempts: 3, parked: false });
    service.stopTaskInbox();
  });

  test('a repeat release of the same task queues no second projection', async () => {
    const { service, facts } = releaseService({ now: () => 9_000 });
    const args = { chatroomId: 'room-1', role: 'builder', taskId: 'task-1' };

    await expect(service.releaseTaskAfterTurnFailure(args)).resolves.toEqual({
      released: true,
      status: 'pending',
      updatedAt: 9_000,
    });
    await expect(service.releaseTaskAfterTurnFailure(args)).resolves.toEqual({
      released: false,
      status: 'pending',
      updatedAt: 9_000,
    });
    await service.flushTaskProjections();
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ taskId: 'task-1', status: 'pending', occurredAt: 9_000 });
    service.stopTaskInbox();
  });

  test('a release of a task missing from the local store throws without a projection', async () => {
    const { service, facts } = releaseService();

    await expect(
      service.releaseTaskAfterTurnFailure({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'missing',
      })
    ).rejects.toThrow('task is not in the local task store');
    await service.flushTaskProjections();
    expect(facts).toEqual([]);
    service.stopTaskInbox();
  });
});

describe('TaskService completion', () => {
  function completionService(now = 9_000) {
    const repository = createInMemoryTaskStateRepository();
    repository.upsert(activeTask({ taskId: 'task-1', status: 'in_progress' }));
    repository.upsert(activeTask({ taskId: 'task-2', status: 'acknowledged' }));
    repository.upsert(activeTask({ taskId: 'task-3', status: 'pending' }));
    repository.upsert(
      activeTask({
        taskId: 'task-planner',
        status: 'in_progress',
        assignedTo: 'planner',
        agentConfig: { role: 'planner', machineId: 'machine-1' },
      })
    );
    const { mutation, facts } = projectionBackend();
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      taskStateRepository: repository,
      backend: { mutation: mutation as never, query: vi.fn(async () => []) as never },
      now: () => now,
    });
    return { service, mutation, facts };
  }

  test('completes one task locally and projects completed once with completedAt', async () => {
    const { service, mutation, facts } = completionService();
    const args = { chatroomId: 'room-1', role: 'builder', taskId: 'task-1' };

    expect(service.completeTask(args)).toBe(true);

    expect(service.listTasksForRole('room-1', 'builder').map((task) => task.taskId)).toEqual([
      'task-2',
      'task-3',
    ]);
    expect(service.taskInboxState.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
      status: 'completed',
      updatedAt: 9_000,
    });
    await service.flushTaskProjections();
    expect(facts).toEqual([
      expect.objectContaining({
        machineId: 'machine-1',
        taskId: 'task-1',
        status: 'completed',
        occurredAt: 9_000,
        assignedTo: 'builder',
        completedAt: 9_000,
      }),
    ]);
    expect(mutation.mock.calls.map(([fn]) => getFunctionName(fn as never))).not.toContain(
      COMPLETE_MUTATION
    );

    // A repeated completion sees the completed row and queues no second fact.
    expect(service.completeTask(args)).toBe(false);
    await service.flushTaskProjections();
    expect(facts).toHaveLength(1);
    expect(service.taskInboxState.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
      status: 'completed',
      updatedAt: 9_000,
    });
    service.stopTaskInbox();
  });

  test('completes only the role active tasks and returns their ids', async () => {
    const { service, facts } = completionService();

    expect(service.completeActiveTasksForRole({ chatroomId: 'room-1', role: 'builder' })).toEqual([
      'task-1',
      'task-2',
    ]);

    expect(service.listTasksForRole('room-1', 'builder').map((task) => task.taskId)).toEqual([
      'task-3',
    ]);
    expect(service.taskInboxState.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
      status: 'completed',
    });
    expect(service.taskInboxState.getForRole('room-1', 'builder', 'task-2')).toMatchObject({
      status: 'completed',
    });
    expect(service.listTasksForRole('room-1', 'planner').map((task) => task.taskId)).toEqual([
      'task-planner',
    ]);
    await service.flushTaskProjections();
    expect(facts.map((fact) => [fact.taskId, fact.status])).toEqual([
      ['task-1', 'completed'],
      ['task-2', 'completed'],
    ]);

    // A second handoff finds no active task for the role.
    expect(service.completeActiveTasksForRole({ chatroomId: 'room-1', role: 'builder' })).toEqual(
      []
    );
    await service.flushTaskProjections();
    expect(facts).toHaveLength(2);
    service.stopTaskInbox();
  });

  test('completes nothing for an unknown task or another role', async () => {
    const { service, facts } = completionService();

    expect(service.completeTask({ chatroomId: 'room-1', role: 'builder', taskId: 'missing' })).toBe(
      false
    );
    expect(
      service.completeTask({ chatroomId: 'room-1', role: 'builder', taskId: 'task-planner' })
    ).toBe(false);
    await service.flushTaskProjections();
    expect(facts).toEqual([]);
    expect(service.listTasksForRole('room-1', 'planner').map((task) => task.taskId)).toEqual([
      'task-planner',
    ]);
    service.stopTaskInbox();
  });

  test('recordHandoffOutcome completes sender tasks locally and keeps their rows', async () => {
    const { service, facts } = completionService();
    const args = {
      chatroomId: 'room-1',
      role: 'builder',
      targetRole: 'planner',
      taskIds: ['task-1'],
    };

    await service.recordHandoffOutcome(args);

    expect(service.taskInboxState.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
      status: 'completed',
      updatedAt: 9_000,
    });
    expect(service.listTasksForRole('room-1', 'builder').map((task) => task.taskId)).toEqual([
      'task-2',
      'task-3',
    ]);
    await service.flushTaskProjections();
    expect(facts).toEqual([
      expect.objectContaining({
        taskId: 'task-1',
        status: 'completed',
        occurredAt: 9_000,
        completedAt: 9_000,
      }),
    ]);

    // A second handoff outcome for the completed task queues no second fact.
    await service.recordHandoffOutcome(args);
    await service.flushTaskProjections();
    expect(facts).toHaveLength(1);
    service.stopTaskInbox();
  });

  test('a stale feed row does not resurrect a completed row', async () => {
    const repository = createInMemoryTaskStateRepository();
    repository.upsert(activeTask({ taskId: 'task-1', status: 'in_progress', updatedAt: 2_000 }));
    const { mutation } = projectionBackend();
    const query = vi.fn(async () =>
      activeTask({ taskId: 'task-1', status: 'pending', updatedAt: 8_000 })
    );
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      taskStateRepository: repository,
      backend: { mutation: mutation as never, query: query as never },
      now: () => 9_000,
    });

    expect(service.completeTask({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' })).toBe(
      true
    );
    await service.reconcileTasksFromBackend();

    expect(service.listTasksForRole('room-1', 'builder')).toEqual([]);
    expect(service.taskInboxState.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
      status: 'completed',
      updatedAt: 9_000,
    });
    service.stopTaskInbox();
  });

  test('pruneSyncedCompleted runs at the start of the snapshot reconcile, before the fetch', async () => {
    const repository = createInMemoryTaskStateRepository();
    repository.upsert(activeTask({ taskId: 'task-1', status: 'in_progress', updatedAt: 2_000 }));
    const { mutation } = projectionBackend();
    let queried = false;
    let rowAtFetch: AssignedTask | null | undefined;
    const query = vi.fn(async () => {
      if (!queried) {
        queried = true;
        rowAtFetch = repository.getForRole('room-1', 'builder', 'task-1');
      }
      return [];
    });
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      taskStateRepository: repository,
      backend: { mutation: mutation as never, query: query as never },
      now: () => 9_000,
    });

    expect(service.completeTask({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' })).toBe(
      true
    );
    await service.flushTaskProjections();
    expect(repository.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
      status: 'completed',
    });

    await service.reconcileTasksFromBackend();

    expect(rowAtFetch).toBeNull();
    expect(repository.getForRole('room-1', 'builder', 'task-1')).toBeNull();
    service.stopTaskInbox();
  });

  test('pruneSyncedCompleted keeps a completed row that still has a pending sync', async () => {
    const repository = createInMemoryTaskStateRepository();
    repository.upsert(activeTask({ taskId: 'task-1', status: 'in_progress', updatedAt: 2_000 }));
    repository.completeTaskLocally({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      occurredAt: 9_000,
    });
    const { mutation } = projectionBackend();
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      taskStateRepository: repository,
      backend: { mutation: mutation as never, query: vi.fn(async () => []) as never },
      now: () => 9_000,
    });

    await service.reconcileTasksFromBackend();

    expect(repository.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
      status: 'completed',
      updatedAt: 9_000,
    });
    expect(service.listTasksForRole('room-1', 'builder')).toEqual([]);
    expect(repository.listPendingProjections()).toHaveLength(1);
    service.stopTaskInbox();
  });
});

describe('TaskService promotion', () => {
  function promotionService(
    statuses: readonly ReturnType<typeof activeTask>[],
    now = 9_000,
    promoteResponse?: () => Promise<unknown>,
    applyError?: Error
  ) {
    const repository = createInMemoryTaskStateRepository();
    for (const status of statuses) repository.upsert(status);
    const { mutation, facts, promotionCalls, callOrder } = projectionBackend(
      promoteResponse,
      applyError ? { applyError } : {}
    );
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      taskStateRepository: repository,
      backend: { mutation: mutation as never, query: vi.fn(async () => []) as never },
      now: () => now,
    });
    return { service, mutation, facts, promotionCalls, callOrder, repository };
  }

  test('completing the last active task in a room requests one ingress promotion', async () => {
    const { service, promotionCalls } = promotionService([
      activeTask({ taskId: 'task-1', status: 'in_progress' }),
    ]);

    expect(service.completeTask({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' })).toBe(
      true
    );

    await vi.waitFor(() => expect(promotionCalls).toHaveLength(1));
    expect(promotionCalls).toEqual([
      { sessionId: 'session-1', machineId: 'machine-1', chatroomId: 'room-1' },
    ]);
    service.stopTaskInbox();
  });

  test('completing a task while another active task remains in the room requests no promotion', async () => {
    const { service, promotionCalls } = promotionService([
      activeTask({ taskId: 'task-1', status: 'in_progress' }),
      activeTask({ taskId: 'task-2', status: 'pending' }),
    ]);

    expect(service.completeTask({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' })).toBe(
      true
    );

    expect(promotionCalls).toEqual([]);
    service.stopTaskInbox();
  });

  test('completing an active task in another room does not block this room promotion', async () => {
    const { service, promotionCalls } = promotionService([
      activeTask({ taskId: 'task-1', status: 'in_progress' }),
      activeTask({ taskId: 'task-other', chatroomId: 'room-2', status: 'pending' }),
    ]);

    expect(service.completeTask({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' })).toBe(
      true
    );

    await vi.waitFor(() => expect(promotionCalls).toHaveLength(1));
    service.stopTaskInbox();
  });

  test('completing a task applies its projection before requesting promotion', async () => {
    const { service, callOrder } = promotionService([
      activeTask({ taskId: 'task-1', status: 'in_progress' }),
    ]);

    expect(service.completeTask({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' })).toBe(
      true
    );

    await vi.waitFor(() => expect(callOrder).toContain('promote'));
    expect(callOrder).toEqual(['apply', 'promote']);
    service.stopTaskInbox();
  });

  test('requestPromotion skips the ingress mutation when a local active task exists', async () => {
    const { service, promotionCalls } = promotionService([
      activeTask({ taskId: 'task-1', status: 'pending' }),
    ]);

    await expect(service.requestPromotion({ chatroomId: 'room-1' })).resolves.toEqual({
      requested: false,
      reason: 'active_task_exists',
    });
    expect(promotionCalls).toEqual([]);
    service.stopTaskInbox();
  });

  test('requestPromotion calls the ingress mutation when the room is idle', async () => {
    const { service, promotionCalls } = promotionService([]);

    await expect(service.requestPromotion({ chatroomId: 'room-1' })).resolves.toMatchObject({
      requested: true,
      promoted: true,
      reason: 'success',
    });
    expect(promotionCalls).toHaveLength(1);
    service.stopTaskInbox();
  });

  test('requestPromotion reports a gateway failure as not promoted', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { service, promotionCalls } = promotionService([], 9_000, async () => {
      throw new Error('network down');
    });

    await expect(service.requestPromotion({ chatroomId: 'room-1' })).resolves.toEqual({
      requested: true,
      promoted: false,
      reason: 'error',
    });
    expect(promotionCalls).toHaveLength(1);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
    service.stopTaskInbox();
  });

  test('requestPromotion reports an ingress active_task_exists answer without hiding it', async () => {
    const { service, promotionCalls } = promotionService([], 9_000, async () => ({
      promoted: false,
      reason: 'active_task_exists',
      taskId: null,
    }));

    await expect(service.requestPromotion({ chatroomId: 'room-1' })).resolves.toEqual({
      requested: true,
      promoted: false,
      reason: 'active_task_exists',
    });
    expect(promotionCalls).toHaveLength(1);
    service.stopTaskInbox();
  });

  test('requestPromotion returns projection_pending and skips the ingress call when the flush fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { service, promotionCalls, repository } = promotionService(
      [activeTask({ taskId: 'task-1', status: 'in_progress' })],
      9_000,
      undefined,
      new Error('projection write failed')
    );

    expect(service.completeTask({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' })).toBe(
      true
    );
    await expect(service.requestPromotion({ chatroomId: 'room-1' })).resolves.toEqual({
      requested: false,
      reason: 'projection_pending',
    });
    expect(repository.listPendingProjections()).toHaveLength(1);
    expect(promotionCalls).toEqual([]);
    error.mockRestore();
    service.stopTaskInbox();
  });

  test('completing a task that has no local row requests no promotion', () => {
    const { service, promotionCalls } = promotionService([]);

    expect(service.completeTask({ chatroomId: 'room-1', role: 'builder', taskId: 'missing' })).toBe(
      false
    );
    expect(promotionCalls).toEqual([]);
    service.stopTaskInbox();
  });

  test('a handoff batch completes without promotion; recordHandoffOutcome requests it only when the room is idle', async () => {
    const { service, promotionCalls } = promotionService([
      activeTask({ taskId: 'task-1', status: 'in_progress' }),
    ]);

    expect(service.completeActiveTasksForRole({ chatroomId: 'room-1', role: 'builder' })).toEqual([
      'task-1',
    ]);
    expect(promotionCalls).toEqual([]);

    // Handoff to user: no target task is adopted, so the room is idle.
    await service.recordHandoffOutcome({
      chatroomId: 'room-1',
      role: 'builder',
      targetRole: 'user',
      taskIds: ['task-1'],
    });
    await vi.waitFor(() => expect(promotionCalls).toHaveLength(1));
    service.stopTaskInbox();
  });

  test('recordHandoffOutcome keeps promotion off while the handoff target task is active', async () => {
    const { service, promotionCalls } = promotionService([
      activeTask({ taskId: 'task-1', status: 'in_progress' }),
    ]);

    expect(service.completeActiveTasksForRole({ chatroomId: 'room-1', role: 'builder' })).toEqual([
      'task-1',
    ]);
    await service.recordHandoffOutcome({
      chatroomId: 'room-1',
      role: 'builder',
      targetRole: 'planner',
      taskIds: ['task-1'],
      nextTask: activeTask({
        taskId: 'task-next',
        status: 'pending',
        assignedTo: 'planner',
        agentConfig: { role: 'planner', machineId: 'machine-1' },
      }),
    });

    expect(promotionCalls).toEqual([]);
    service.stopTaskInbox();
  });

  test('an ingress delete of the last active task requests promotion', async () => {
    const { service, promotionCalls } = promotionService([
      activeTask({ taskId: 'task-1', status: 'pending' }),
    ]);

    service.applyTaskChange({
      seq: 1,
      kind: 'task_change',
      chatroomId: 'room-1',
      taskId: 'task-1',
      role: 'builder',
      op: 'delete',
      task: null,
      origin: 'ingress',
    });

    await vi.waitFor(() => expect(promotionCalls).toHaveLength(1));
    service.stopTaskInbox();
  });

  test('an ingress delete with another active task remaining requests no promotion', () => {
    const { service, promotionCalls } = promotionService([
      activeTask({ taskId: 'task-1', status: 'pending' }),
      activeTask({ taskId: 'task-2', status: 'in_progress' }),
    ]);

    service.applyTaskChange({
      seq: 1,
      kind: 'task_change',
      chatroomId: 'room-1',
      taskId: 'task-1',
      role: 'builder',
      op: 'delete',
      task: null,
      origin: 'ingress',
    });

    expect(promotionCalls).toEqual([]);
    service.stopTaskInbox();
  });
});

describe('TaskService team switch reassignment', () => {
  function teamSwitchService(statuses: readonly ReturnType<typeof activeTask>[], now = 9_000) {
    const repository = createInMemoryTaskStateRepository();
    for (const status of statuses) repository.upsert(status);
    const { mutation, facts, promotionCalls } = projectionBackend();
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      taskStateRepository: repository,
      backend: {
        mutation: mutation as never,
        query: vi.fn(async () => ({ exists: true })) as never,
      },
      now: () => now,
    });
    return { service, facts, promotionCalls, repository };
  }

  test('reassigns in-flight tasks to the new entry point and projects pending with assignedTo', async () => {
    const { service, facts } = teamSwitchService([
      activeTask({ taskId: 'task-ack', status: 'acknowledged', assignedTo: 'builder' }),
      activeTask({ taskId: 'task-work', status: 'in_progress', assignedTo: 'builder' }),
    ]);

    expect(
      service.reassignTasksOnTeamSwitch({ chatroomId: 'room-1', entryPointRole: 'planner' })
    ).toEqual(['task-ack', 'task-work']);

    // The rows move to the entry point role as pending.
    expect(service.listTasksForRole('room-1', 'builder')).toEqual([]);
    expect(
      service.listTasksForRole('room-1', 'planner').map((task) => [task.taskId, task.status])
    ).toEqual([
      ['task-ack', 'pending'],
      ['task-work', 'pending'],
    ]);

    await service.flushTaskProjections();
    expect(facts).toEqual([
      expect.objectContaining({
        machineId: 'machine-1',
        taskId: 'task-ack',
        status: 'pending',
        assignedTo: 'planner',
        occurredAt: 9_000,
      }),
      expect.objectContaining({
        machineId: 'machine-1',
        taskId: 'task-work',
        status: 'pending',
        assignedTo: 'planner',
        occurredAt: 9_000,
      }),
    ]);
    service.stopTaskInbox();
  });

  test('reassigns a pending task on a stale role and leaves an entry-point pending task unchanged', async () => {
    const { service, facts } = teamSwitchService([
      activeTask({ taskId: 'stale-pending', status: 'pending', assignedTo: 'architect' }),
      activeTask({
        taskId: 'entry-pending',
        status: 'pending',
        assignedTo: 'planner',
        agentConfig: { role: 'planner', machineId: 'machine-1' },
      }),
      activeTask({ taskId: 'other-room', status: 'pending', chatroomId: 'room-2' }),
    ]);

    expect(
      service.reassignTasksOnTeamSwitch({ chatroomId: 'room-1', entryPointRole: 'planner' })
    ).toEqual(['stale-pending']);

    await service.flushTaskProjections();
    expect(facts).toEqual([
      expect.objectContaining({
        taskId: 'stale-pending',
        status: 'pending',
        assignedTo: 'planner',
      }),
    ]);
    expect(service.listTasksForRole('room-1', 'architect')).toEqual([]);
    expect(service.listTasksForRole('room-1', 'planner').map((task) => task.taskId)).toEqual([
      'stale-pending',
      'entry-pending',
    ]);
    service.stopTaskInbox();
  });

  test('notifies the new entry point role feed after reassignment', () => {
    const { service } = teamSwitchService([
      activeTask({ taskId: 'task-ack', status: 'acknowledged', assignedTo: 'builder' }),
    ]);
    const notifications: string[] = [];
    service.subscribe((notification) => {
      if (notification.kind === 'feed-changed') {
        notifications.push(`${notification.role}:${notification.tasks.length}`);
      }
    });

    service.reassignTasksOnTeamSwitch({ chatroomId: 'room-1', entryPointRole: 'planner' });

    expect(notifications).toContain('planner:1');
    service.stopTaskInbox();
  });

  test('keeps pending tasks with no assignee unchanged', () => {
    const { service, facts } = teamSwitchService([
      activeTask({ taskId: 'unassigned-pending', status: 'pending', assignedTo: undefined }),
    ]);

    expect(
      service.reassignTasksOnTeamSwitch({ chatroomId: 'room-1', entryPointRole: 'planner' })
    ).toEqual([]);
    expect(facts).toEqual([]);
    service.stopTaskInbox();
  });

  test('a repeated team-switch reassignment queues no second projection', async () => {
    const { service, facts } = teamSwitchService([
      activeTask({ taskId: 'task-ack', status: 'acknowledged', assignedTo: 'builder' }),
    ]);

    expect(
      service.reassignTasksOnTeamSwitch({ chatroomId: 'room-1', entryPointRole: 'planner' })
    ).toEqual(['task-ack']);
    expect(
      service.reassignTasksOnTeamSwitch({ chatroomId: 'room-1', entryPointRole: 'planner' })
    ).toEqual([]);
    await service.flushTaskProjections();
    expect(facts).toHaveLength(1);
    service.stopTaskInbox();
  });

  test('an empty entry-point role leaves local tasks unchanged', () => {
    const { service, facts } = teamSwitchService([
      activeTask({ taskId: 'task-ack', status: 'acknowledged', assignedTo: 'builder' }),
    ]);

    expect(
      service.reassignTasksOnTeamSwitch({ chatroomId: 'room-1', entryPointRole: '   ' })
    ).toEqual([]);
    expect(facts).toEqual([]);
    expect(service.listTasksForRole('room-1', 'builder').map((task) => task.taskId)).toEqual([
      'task-ack',
    ]);
    service.stopTaskInbox();
  });
});

describe('TaskService.listMachineTaskRolesForChatroom', () => {
  test('returns normalized distinct roles for assigned tasks on this machine and room', async () => {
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
    expect(query).not.toHaveBeenCalled();
    expect(mutation).not.toHaveBeenCalled();
    service.stopTaskInbox();
  });

  test('returns no roles for an empty store without a backend query', async () => {
    const { service, mutation, query } = recoveryService({ statuses: [] });
    await expect(service.listMachineTaskRolesForChatroom('room-1')).resolves.toEqual([]);
    expect(query).not.toHaveBeenCalled();
    expect(mutation).not.toHaveBeenCalled();
    service.stopTaskInbox();
  });
});

describe('TaskService.loadAssignedTaskForAction', () => {
  test('reports a wrong-room row as missing and the mapped task for the requested room', async () => {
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
    } as never);

    await expect(
      service.loadAssignedTaskForAction({
        chatroomId: 'different-room',
        role: 'builder',
        taskId: 'task-1',
      })
    ).resolves.toEqual({ kind: 'missing' });

    await expect(
      service.loadAssignedTaskForAction({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      })
    ).resolves.toMatchObject({
      kind: 'found',
      task: {
        taskId: 'task-1',
        chatroomId: 'room-1',
        taskContent: 'Do the thing',
      },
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

  test('forgetStaleTask removes the row without a tombstone', async () => {
    const repository = createInMemoryTaskStateRepository();
    const task = {
      ...activeTask({ taskId: 'task-stale', status: 'acknowledged' }),
      updatedAt: 1_000,
    };
    repository.upsert(task);
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      taskStateRepository: repository,
      now: () => 5_000,
      backend: { mutation: vi.fn(), query: vi.fn(async () => []) },
    } as never);

    service.forgetStaleTask({ chatroomId: 'room-1', role: 'builder', taskId: 'task-stale' });

    expect(service.listTasksForRole('room-1', 'builder')).toHaveLength(0);
    expect(service.taskInboxState.getForRole('room-1', 'builder', 'task-stale')).toBeNull();
    // A missing task leaves no tombstone: a later authoritative row can rebuild it.
    expect(repository.upsert({ ...task, updatedAt: 1_000 })).toBe('applied');
    service.stopTaskInbox();
  });

  test('bootstrap recovery releases authoritative acknowledged and in-progress tasks locally', async () => {
    const tasks = [
      activeTask({ taskId: 'task-acknowledged', status: 'acknowledged' }),
      activeTask({ taskId: 'task-in-progress', status: 'in_progress' }),
    ];
    const { mutation, facts } = projectionBackend();
    const repository = {
      record: vi.fn(),
      getLatest: vi.fn().mockResolvedValue(null),
      delete: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    };
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: repository,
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
    expect(service.listTasksForRole('room-1', 'builder').map((task) => task.status)).toEqual([
      'pending',
      'pending',
    ]);
    await service.flushTaskProjections();
    expect(facts.map((fact) => `${String(fact.taskId)}:${String(fact.status)}`).sort()).toEqual([
      'task-acknowledged:pending',
      'task-in-progress:pending',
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
      delete: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    };
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: repository,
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
      backend: { mutation: vi.fn(async () => ({ processed: true })), query },
    });

    await service.startTaskInbox();

    expect(service.listTasksForRole('room-1', 'builder')).toMatchObject([
      { taskId: 'task-rehydrated', status: 'pending', updatedAt: 2_000 },
    ]);
    service.stopTaskInbox();
  });

  test('boot snapshot reconcile adds a pending task missing from a non-empty local store', async () => {
    const local = activeTask({ taskId: 'task-known', status: 'pending' });
    const missing = activeTask({
      taskId: 'task-missing-pending',
      status: 'pending',
      updatedAt: 2_100,
    });
    const query = vi.fn(async () => [local, missing]);
    const { service } = recoveryService({
      statuses: [local],
      query,
    });

    await service.startTaskInbox();

    expect(query).toHaveBeenCalledTimes(1);
    expect(
      service
        .listTasksForRole('room-1', 'builder')
        .map((task) => task.taskId)
        .sort()
    ).toEqual(['task-known', 'task-missing-pending']);
    service.stopTaskInbox();
  });

  test('a concurrent stream arrival during an in-flight snapshot reconcile is not removed', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const existing = activeTask({ taskId: 'task-existing', status: 'pending', updatedAt: 2_000 });
      const departed = activeTask({ taskId: 'task-departed', status: 'pending', updatedAt: 2_000 });
      const arrived = activeTask({
        taskId: 'task-arrived',
        status: 'pending',
        updatedAt: 2_200,
        createdAt: 2_200,
      });
      const addedBySnapshot = activeTask({
        taskId: 'task-snapshot-add',
        status: 'pending',
        updatedAt: 2_100,
        createdAt: 2_100,
      });
      const updatedBySnapshot = activeTask({
        taskId: 'task-existing',
        status: 'acknowledged',
        updatedAt: 2_300,
      });
      let resolveSnapshot: ((tasks: readonly AssignedTask[]) => void) | undefined;
      const query = vi.fn(
        () =>
          new Promise<readonly AssignedTask[]>((resolve) => {
            resolveSnapshot = resolve;
          })
      );
      const { service } = recoveryService({
        statuses: [existing, departed],
        query,
      });

      const reconcile = service.reconcileTasksFromBackend();
      // Let the snapshot query start, then deliver a stream arrival before it resolves.
      await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(1));
      service.applyTaskChange({
        seq: 1,
        kind: 'task_change',
        chatroomId: 'room-1',
        taskId: 'task-arrived',
        role: 'builder',
        op: 'upsert',
        task: arrived,
        origin: 'ingress',
      });
      resolveSnapshot?.([updatedBySnapshot, addedBySnapshot]);
      await reconcile;

      const byId = new Map(
        service.listTasksForRole('room-1', 'builder').map((task) => [task.taskId, task])
      );
      expect(byId.get('task-arrived')).toMatchObject({ status: 'pending', updatedAt: 2_200 });
      expect(byId.get('task-snapshot-add')).toMatchObject({ status: 'pending' });
      expect(byId.get('task-existing')).toMatchObject({
        status: 'acknowledged',
        updatedAt: 2_300,
      });
      // The snapshot fetch raced with stream state, so removals are skipped this pass.
      expect(byId.has('task-departed')).toBe(true);
      expect(log.mock.calls.join('\n')).toContain('stream epoch changed');
      service.stopTaskInbox();
    } finally {
      log.mockRestore();
    }
  });

  test('a failed snapshot reconcile from the backend is logged and swallowed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const existing = activeTask({ taskId: 'task-known', status: 'pending' });
      const query = vi.fn(async () => {
        throw new Error('snapshot unavailable');
      });
      const { service } = recoveryService({ statuses: [existing], query });

      await expect(service.reconcileTasksFromBackend()).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('snapshot reconcile failed'));
      expect(service.listTasksForRole('room-1', 'builder')).toMatchObject([
        { taskId: 'task-known' },
      ]);
      service.stopTaskInbox();
    } finally {
      warn.mockRestore();
    }
  });

  test('a rejected projection logs context, reconciles the snapshot, and acknowledges the fact', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const stale = activeTask({ taskId: 'task-stale', status: 'pending', updatedAt: 2_000 });
      const listActiveName = getFunctionName(api.daemon.taskStatus.listActive);
      const presenceName = getFunctionName(api.daemon.taskStatus.getTaskPresence);
      const query = vi.fn(async (fn: unknown) => {
        const name = getFunctionName(fn as never);
        if (name === listActiveName) return [];
        if (name === presenceName) return { exists: true };
        return [];
      });
      const { service, mutation, repository } = recoveryService({
        statuses: [stale],
        query,
        applyResult: 'rejected',
      });

      service.startTask({ chatroomId: 'room-1', role: 'builder', taskId: 'task-stale' });
      expect(repository.listPendingProjections()).toHaveLength(1);

      await service.flushTaskProjections();

      // The rejected fact is terminal for the outbox, so it drains.
      expect(repository.listPendingProjections()).toEqual([]);
      await vi.waitFor(() =>
        expect(
          query.mock.calls.filter(([fn]) => getFunctionName(fn as never) === listActiveName)
        ).toHaveLength(1)
      );
      await vi.waitFor(() => expect(service.listTasksForRole('room-1', 'builder')).toEqual([]));

      const warnings = warn.mock.calls.map((args) => args.join(' ')).join('\n');
      expect(warnings).toContain('task projection rejected');
      expect(warnings).toContain('machine=machine-1');
      expect(warnings).toContain('chatroom=room-1');
      expect(warnings).toContain('task=task-stale');
      const applyCalls = mutation.mock.calls.filter(
        ([fn]) => getFunctionName(fn as never) === PROJECTION_ENDPOINT
      );
      expect(applyCalls).toHaveLength(1);
      service.stopTaskInbox();
    } finally {
      warn.mockRestore();
    }
  });

  test('a burst of rejected projections coalesces into one snapshot reconcile', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const staleA = activeTask({ taskId: 'task-a', status: 'pending', updatedAt: 2_000 });
      const staleB = activeTask({ taskId: 'task-b', status: 'pending', updatedAt: 2_000 });
      const listActiveName = getFunctionName(api.daemon.taskStatus.listActive);
      const presenceName = getFunctionName(api.daemon.taskStatus.getTaskPresence);
      const query = vi.fn(async (fn: unknown) => {
        const name = getFunctionName(fn as never);
        if (name === listActiveName) return [];
        if (name === presenceName) return { exists: true };
        return [];
      });
      const { service, mutation, repository } = recoveryService({
        statuses: [staleA, staleB],
        query,
        applyResult: 'rejected',
      });

      service.startTask({ chatroomId: 'room-1', role: 'builder', taskId: 'task-a' });
      service.startTask({ chatroomId: 'room-1', role: 'builder', taskId: 'task-b' });
      await service.flushTaskProjections();
      expect(repository.listPendingProjections()).toEqual([]);

      const listActiveCalls = () =>
        query.mock.calls.filter(([fn]) => getFunctionName(fn as never) === listActiveName);
      await vi.waitFor(() => expect(listActiveCalls()).toHaveLength(1));
      await vi.waitFor(() => expect(service.listTasksForRole('room-1', 'builder')).toEqual([]));
      const applyCalls = () =>
        mutation.mock.calls.filter(([fn]) => getFunctionName(fn as never) === PROJECTION_ENDPOINT);
      expect(applyCalls()).toHaveLength(2);

      // Wait past the debounce window to prove neither rejection replays.
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(listActiveCalls()).toHaveLength(1);
      expect(applyCalls()).toHaveLength(2);
      service.stopTaskInbox();
    } finally {
      warn.mockRestore();
    }
  });

  test('bootstrap recovery keeps handoff-covered and V2 exhausted tasks parked', async () => {
    const tasks = [activeTask({ taskId: 'covered' }), activeTask({ taskId: 'exhausted' })];
    const repository = {
      record: vi.fn(),
      getLatest: vi.fn().mockResolvedValue({ taskIds: ['covered'] }),
      delete: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    };
    const { service, facts } = recoveryService({
      statuses: tasks,
      query: vi.fn(async () => tasks),
      handoffRepository: repository,
    });
    const exhaustedArgs = { chatroomId: 'room-1', role: 'builder', taskId: 'exhausted' };
    await parkUncoveredTurn(service, exhaustedArgs);

    await service.startTaskInbox();

    expect(repository.getLatest).toHaveBeenCalledWith('room-1', 'builder');
    await service.flushTaskProjections();
    expect(facts).toEqual([]);
    expect(
      service
        .listTasksForRole('room-1', 'builder')
        .map((task) => `${task.taskId}:${task.status}`)
        .sort()
    ).toEqual(['covered:in_progress', 'exhausted:in_progress']);
    service.stopTaskInbox();
  });

  test('a seed read failure is logged and leaves the store for stream ingress', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const query = vi.fn().mockRejectedValue(new Error('initial status read failure'));
      const { service, mutation } = recoveryService({ statuses: [], query, seedStore: false });

      await service.startTaskInbox();

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('task-status bootstrap failed'),
        expect.anything()
      );
      expect(query).toHaveBeenCalledTimes(1);
      expect(mutation).not.toHaveBeenCalled();
      expect(service.listAllTasks()).toEqual([]);
      service.stopTaskInbox();
    } finally {
      warn.mockRestore();
    }
  });

  test('bootstrap recovery backs off after a local release failure and cancels retry on stop', async () => {
    vi.useFakeTimers();
    try {
      const task = activeTask({ taskId: 'release-retry', status: 'in_progress' });
      const query = vi.fn().mockResolvedValueOnce([task]).mockResolvedValue([]);
      let releaseCalls = 0;
      const { service, facts } = recoveryService({
        statuses: [],
        query,
        seedStore: false,
        wrapRepository: (repository) => ({
          ...repository,
          releaseTaskLocally: () => {
            releaseCalls += 1;
            throw new Error('temporary release failure');
          },
        }),
      });

      await service.startTaskInbox();
      expect(releaseCalls).toBe(1);
      expect(query).toHaveBeenCalledTimes(1);
      service.stopTaskInbox();

      await vi.advanceTimersByTimeAsync(30_000);
      expect(releaseCalls).toBe(1);
      expect(facts).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  test('a task change after a bootstrap failure releases the stored task once', async () => {
    vi.useFakeTimers();
    try {
      const task = activeTask({ taskId: 'task-1', status: 'in_progress' });
      const query = vi.fn().mockResolvedValueOnce([task]).mockResolvedValue([]);
      let releaseCalls = 0;
      const { service, facts } = recoveryService({
        statuses: [],
        query,
        seedStore: false,
        wrapRepository: (repository) => ({
          ...repository,
          releaseTaskLocally: (input) => {
            releaseCalls += 1;
            if (releaseCalls === 1) throw new Error('temporary release failure');
            return repository.releaseTaskLocally(input);
          },
        }),
      });

      await service.startTaskInbox();
      expect(releaseCalls).toBe(1);

      createTaskChangeFeed(service).pushStatuses([{ ...task, updatedAt: 3_000 }]);
      await vi.advanceTimersByTimeAsync(0);
      expect(releaseCalls).toBe(2);
      expect(service.listTasksForRole('room-1', 'builder')).toMatchObject([
        { taskId: 'task-1', status: 'pending' },
      ]);
      await service.flushTaskProjections();
      expect(facts).toHaveLength(1);
      expect(facts[0]).toMatchObject({ taskId: 'task-1', status: 'pending' });

      // The earlier retry timer finds recovery already complete and does no work.
      await vi.advanceTimersByTimeAsync(30_000);
      expect(releaseCalls).toBe(2);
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
      backend: { mutation, query },
    });
    const notifications: unknown[] = [];
    service.subscribe((notification) => {
      notifications.push(notification);
    });
    await service.startTaskInbox();
    const feed = createTaskChangeFeed(service);
    feed.pushStatuses([task]);
    await vi.waitFor(() => expect(notifications).toHaveLength(1));
    expect(notifications[0]).toMatchObject({
      kind: 'feed-changed',
      chatroomId: 'room-1',
      role: 'builder',
      tasks: [expect.objectContaining({ taskId: 'task-1' })],
    });
    expect(service.listTasksForRole('room-1', 'builder')).toHaveLength(1);

    feed.pushStatuses([task]);
    await Promise.resolve();
    await Promise.resolve();
    expect(notifications).toHaveLength(1);

    feed.pushStatuses([{ ...task, updatedAt: 3_000 }]);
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
      backend: { mutation: vi.fn(async () => ({ processed: true })), query },
    });
    const notifications: { kind: string; role?: string; tasks?: readonly unknown[] }[] = [];
    service.subscribe((notification) => {
      notifications.push(notification as never);
    });
    await service.startTaskInbox();
    await vi.waitFor(() => expect(notifications).toHaveLength(2));

    const bumpedBuilder = { ...builderTask, updatedAt: 4_000 };
    createTaskChangeFeed(service).pushStatuses([bumpedBuilder, reviewerTask]);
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

  test('a duplicate task change keeps the prior read model and emits no notification', async () => {
    const task = activeTask({ taskId: 'task-1', status: 'pending', updatedAt: 1_000 });
    const query = vi.fn().mockResolvedValueOnce([task]).mockResolvedValue([]);
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      backend: { mutation: vi.fn(async () => ({ processed: true })), query },
    });
    const notifications: unknown[] = [];
    service.subscribe((notification) => {
      notifications.push(notification);
    });

    try {
      await service.startTaskInbox();
      await vi.waitFor(() => expect(notifications).toHaveLength(1));

      createTaskChangeFeed(service).pushStatuses([task]);
      await Promise.resolve();
      expect(notifications).toHaveLength(1);
      expect(service.listTasksForRole('room-1', 'builder')).toMatchObject([
        { taskId: 'task-1', status: 'pending' },
      ]);
    } finally {
      service.stopTaskInbox();
    }
  });
});

function trackerService(
  mutation: ReturnType<typeof vi.fn>,
  query?: ReturnType<typeof vi.fn>,
  options: {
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
    const taskChangeFeed = createTaskChangeFeed(service);
    return {
      service,
      queries,
      getTaskPresenceName,
      start: async () => {
        await service.startTaskInbox();
      },
      emitFeed: (next: unknown[]) => {
        feed = next;
        taskChangeFeed.pushStatuses(next as never);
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

describe('TaskService mirror reconcile safety net', () => {
  test('periodic reconcile fires on the timer and stops after stopTaskInbox', async () => {
    vi.useFakeTimers();
    try {
      const query = vi.fn(async () => []);
      const { service } = recoveryService({ statuses: [], query });

      await service.startTaskInbox();
      expect(query).toHaveBeenCalledTimes(1);
      expect(service.debugState('room-1').mirrorReconcile).toMatchObject({
        attemptCount: 1,
        successCount: 1,
        failureCount: 0,
      });

      await vi.advanceTimersByTimeAsync(TASK_MIRROR_RECONCILE_INTERVAL_MS);
      expect(query).toHaveBeenCalledTimes(2);
      expect(service.debugState('room-1').mirrorReconcile).toMatchObject({
        attemptCount: 2,
        successCount: 2,
        failureCount: 0,
      });

      service.stopTaskInbox();
      await vi.advanceTimersByTimeAsync(TASK_MIRROR_RECONCILE_INTERVAL_MS * 2);
      expect(query).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test('periodic reconcile logs a backend failure and continues with the next tick', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const query = vi
        .fn()
        .mockResolvedValueOnce([])
        .mockRejectedValueOnce(new Error('backend unavailable'))
        .mockResolvedValue([]);
      const { service } = recoveryService({ statuses: [], query });

      await service.startTaskInbox();
      await vi.advanceTimersByTimeAsync(TASK_MIRROR_RECONCILE_INTERVAL_MS);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('snapshot reconcile failed'));
      expect(service.debugState('room-1').mirrorReconcile).toMatchObject({
        attemptCount: 2,
        successCount: 1,
        failureCount: 1,
        lastError: 'backend unavailable',
      });

      await vi.advanceTimersByTimeAsync(TASK_MIRROR_RECONCILE_INTERVAL_MS);
      expect(query).toHaveBeenCalledTimes(3);
      expect(service.debugState('room-1').mirrorReconcile).toMatchObject({
        attemptCount: 3,
        successCount: 2,
        failureCount: 1,
      });
      service.stopTaskInbox();
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  test('periodic reconcile never overlaps an in-flight pass and coalesces one trailing pass', async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      let active = 0;
      let maxActive = 0;
      let releaseSecond: (() => void) | undefined;
      const secondGate = new Promise<void>((resolve) => {
        releaseSecond = resolve;
      });
      const query = vi.fn(async () => {
        calls += 1;
        active += 1;
        maxActive = Math.max(maxActive, active);
        try {
          if (calls === 2) await secondGate;
          return [];
        } finally {
          active -= 1;
        }
      });
      const { service } = recoveryService({ statuses: [], query });

      await service.startTaskInbox();
      await vi.advanceTimersByTimeAsync(TASK_MIRROR_RECONCILE_INTERVAL_MS);
      expect(calls).toBe(2);
      expect(service.debugState('room-1').mirrorReconcile.inFlight).toBe(true);

      await vi.advanceTimersByTimeAsync(TASK_MIRROR_RECONCILE_INTERVAL_MS);
      expect(calls).toBe(2);
      expect(maxActive).toBe(1);

      releaseSecond?.();
      for (let i = 0; i < 20; i += 1) {
        await Promise.resolve();
        if (calls >= 3 && !service.debugState('room-1').mirrorReconcile.inFlight) break;
      }
      expect(calls).toBe(3);
      expect(maxActive).toBe(1);
      expect(service.debugState('room-1').mirrorReconcile.inFlight).toBe(false);
      service.stopTaskInbox();
    } finally {
      vi.useRealTimers();
    }
  });

  test('stream reset schedules a snapshot reconcile out of band and the epoch guard keeps a concurrent replay', async () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      let calls = 0;
      let resolveSecondSnapshot: ((tasks: readonly AssignedTask[]) => void) | undefined;
      const query = vi.fn(() => {
        calls += 1;
        if (calls === 1) return Promise.resolve<readonly AssignedTask[]>([]);
        return new Promise<readonly AssignedTask[]>((resolve) => {
          resolveSecondSnapshot = resolve;
        });
      });
      const { service } = recoveryService({ statuses: [], query });

      await service.startTaskInbox();
      expect(query).toHaveBeenCalledTimes(1);

      service.resetTaskStreamState();
      expect(query).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(query).toHaveBeenCalledTimes(2);

      const replayedDuringFetch = activeTask({
        taskId: 'task-replayed',
        status: 'pending',
        updatedAt: 2_500,
        createdAt: 2_500,
      });
      service.applyTaskChange({
        seq: 1,
        kind: 'task_change',
        chatroomId: 'room-1',
        taskId: 'task-replayed',
        role: 'builder',
        op: 'upsert',
        task: replayedDuringFetch,
        origin: 'ingress',
      });
      const snapshotOnly = activeTask({
        taskId: 'task-snapshot',
        status: 'pending',
        updatedAt: 2_400,
        createdAt: 2_400,
      });
      resolveSecondSnapshot?.([snapshotOnly]);
      for (let i = 0; i < 10; i += 1) await Promise.resolve();

      expect(
        service
          .listTasksForRole('room-1', 'builder')
          .map((task) => task.taskId)
          .sort()
      ).toEqual(['task-replayed', 'task-snapshot']);
      expect(service.debugState('room-1').mirrorReconcile).toMatchObject({
        attemptCount: 2,
        successCount: 2,
        failureCount: 0,
        lastPass: { added: 1, updated: 0, removed: 0, removalsSkippedByEpoch: 1 },
      });
      expect(log.mock.calls.join('\n')).toContain('stream epoch changed');
      service.stopTaskInbox();
    } finally {
      log.mockRestore();
      vi.useRealTimers();
    }
  });

  test('debugState reports mirror reconcile pass counts after boot', async () => {
    const keptBefore = activeTask({ taskId: 'task-kept', status: 'pending', updatedAt: 2_000 });
    const removedBefore = activeTask({
      taskId: 'task-removed',
      status: 'pending',
      updatedAt: 2_000,
    });
    const keptAfter = activeTask({ taskId: 'task-kept', status: 'in_progress', updatedAt: 2_100 });
    const addedAfter = activeTask({
      taskId: 'task-added',
      status: 'pending',
      updatedAt: 2_200,
      createdAt: 2_200,
    });
    const listActiveName = getFunctionName(api.daemon.taskStatus.listActive);
    const presenceName = getFunctionName(api.daemon.taskStatus.getTaskPresence);
    const query = vi.fn(async (fn: unknown) => {
      const name = getFunctionName(fn as never);
      if (name === listActiveName) return [keptAfter, addedAfter];
      if (name === presenceName) return { exists: true };
      return [];
    });
    const { service } = recoveryService({
      statuses: [keptBefore, removedBefore],
      query,
      now: () => 12_345,
    });

    await service.startTaskInbox();

    expect(service.debugState('room-1').mirrorReconcile).toEqual({
      attemptCount: 1,
      successCount: 1,
      failureCount: 0,
      inFlight: false,
      lastAttemptAt: 12_345,
      lastSuccessAt: 12_345,
      lastError: null,
      lastPass: { added: 1, updated: 1, removed: 1, removalsSkippedByEpoch: 0 },
    });
    service.stopTaskInbox();
  });

  test('debugState reports a bounded last error after a failed boot reconcile', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const longMessage = `snapshot-read-failed ${'x'.repeat(400)}`;
      const query = vi.fn(async () => {
        throw new Error(longMessage);
      });
      const { service } = recoveryService({ statuses: [], query, now: () => 777 });

      await service.startTaskInbox();

      const stats = service.debugState('room-1').mirrorReconcile;
      expect(stats).toMatchObject({
        attemptCount: 1,
        successCount: 0,
        failureCount: 1,
        inFlight: false,
        lastAttemptAt: 777,
        lastSuccessAt: null,
        lastPass: null,
      });
      expect(stats.lastError).not.toBeNull();
      expect(stats.lastError?.length).toBeLessThanOrEqual(200);
      expect(stats.lastError).toContain('snapshot-read-failed');
      service.stopTaskInbox();
    } finally {
      warn.mockRestore();
    }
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
    const service = trackerService(mutation, query);
    await service.startTaskInbox();
    const taskChangeFeed = createTaskChangeFeed(service);
    const args = { chatroomId: 'room-1', role: 'builder', taskId: 'task-1' };
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await service.recordTurnFailure(args);
    }
    await parkUncoveredTurn(service, args);
    expect(service.isRedeliveryExhausted(args)).toBe(true);

    taskChangeFeed.pushStatuses([]);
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
    const service = trackerService(mutation, query);
    await service.startTaskInbox();
    const taskChangeFeed = createTaskChangeFeed(service);
    const args = { chatroomId: 'room-1', role: 'builder', taskId: 'task-1' };
    service.confirmNudgeSent({ ...args, sessionKey: '1:a' });

    taskChangeFeed.pushStatuses([{ ...task, status: 'pending', updatedAt: 3_000 }]);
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
    const service = trackerService(mutation, query);
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await service.recordTurnFailure(args);
    }
    await service.startTaskInbox();
    createTaskChangeFeed(service).pushStatuses([]);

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
    // Fresh service: no failure was recorded in this daemon run.
    const service = trackerService(mutation, query);

    await service.startTaskInbox();
    createTaskChangeFeed(service).pushStatuses([]);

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
    (service.taskInboxState as unknown as { upsert(tasks: unknown[]): void }).upsert([inProgress]);
    await parkUncoveredTurn(service, { chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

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
    (service.taskInboxState as unknown as { upsert(tasks: unknown[]): void }).upsert([inProgress]);
    await parkUncoveredTurn(service, { chatroomId: 'room-1', role: 'builder', taskId: 'task-1' });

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

describe('TaskService local task start on turn progress', () => {
  const acknowledged = activeTask({ status: 'acknowledged', updatedAt: 2_000 });
  const PROJECTION_ENDPOINT = getFunctionName(api.daemon.taskProjection.apply);

  function projectionFacts() {
    const facts: Record<string, unknown>[] = [];
    const mutation = vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      if (getFunctionName(fn as never) === PROJECTION_ENDPOINT) {
        facts.push(...((args.facts as Record<string, unknown>[]) ?? []));
        return { results: ['applied'] };
      }
      return { marked: true, cleared: true };
    });
    return { mutation, facts };
  }

  test('first turn progress starts the task locally and projects in_progress once with startedAt', async () => {
    const { mutation, facts } = projectionFacts();
    const service = trackerService(mutation, vi.fn().mockResolvedValue([]), { now: () => 5_000 });
    await service.startTaskInbox();
    createTaskChangeFeed(service).pushStatuses([acknowledged]);

    await service.handleAgentTurnProgress({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
    });

    expect(service.listTasksForRole('room-1', 'builder')).toMatchObject([
      { status: 'in_progress', updatedAt: 5_000 },
    ]);
    await vi.waitFor(() => expect(facts).toHaveLength(1));
    expect(facts[0]).toMatchObject({
      machineId: 'machine-1',
      taskId: 'task-1',
      status: 'in_progress',
      occurredAt: 5_000,
      assignedTo: 'builder',
      startedAt: 5_000,
    });
    const names = mutation.mock.calls.map(([fn]) => getFunctionName(fn as never));
    expect(names).not.toContain(getFunctionName(api.tasks.readTask as never));
    expect([...names].sort()).toEqual(
      [
        PROJECTION_ENDPOINT,
        getFunctionName(api.taskDeliveryReceipts.markStarted as never),
        getFunctionName(api.daemon.taskStatus.clearDeliveryFailure as never),
      ].sort()
    );
    service.stopTaskInbox();
  });

  test('a duplicate first-progress start queues no second projection fact', async () => {
    const { mutation, facts } = projectionFacts();
    const service = trackerService(mutation, vi.fn().mockResolvedValue([]), { now: () => 5_000 });
    await service.startTaskInbox();
    createTaskChangeFeed(service).pushStatuses([acknowledged]);

    await service.handleAgentTurnProgress({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
    });
    await service.handleAgentTurnProgress({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
    });

    await vi.waitFor(() => expect(facts).toHaveLength(1));
    expect(service.startTask({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' })).toEqual({
      kind: 'already-started',
    });
    await Promise.resolve();
    expect(facts).toHaveLength(1);
    service.stopTaskInbox();
  });

  test('first progress on a task missing from the local store queues no projection', async () => {
    const { mutation, facts } = projectionFacts();
    const service = trackerService(mutation, vi.fn().mockResolvedValue([]), { now: () => 5_000 });
    await service.startTaskInbox();

    await expect(
      service.handleAgentTurnProgress({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
      })
    ).resolves.toBeUndefined();

    expect(service.startTask({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' })).toEqual({
      kind: 'missing',
    });
    await Promise.resolve();
    expect(facts).toEqual([]);
    const names = mutation.mock.calls.map(([fn]) => getFunctionName(fn as never));
    expect(names).not.toContain(getFunctionName(api.tasks.readTask as never));
    service.stopTaskInbox();
  });

  test('a start of a pending task projects in_progress with startedAt', async () => {
    const { mutation, facts } = projectionFacts();
    const service = trackerService(mutation, vi.fn().mockResolvedValue([]), { now: () => 7_000 });
    await service.startTaskInbox();
    createTaskChangeFeed(service).pushStatuses([
      activeTask({ status: 'pending', updatedAt: 2_000 }),
    ]);

    const outcome = service.startTask({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
    });

    expect(outcome.kind).toBe('started');
    await vi.waitFor(() => expect(facts).toHaveLength(1));
    expect(facts[0]).toMatchObject({
      taskId: 'task-1',
      status: 'in_progress',
      occurredAt: 7_000,
      startedAt: 7_000,
    });
    expect(service.listTasksForRole('room-1', 'builder')).toMatchObject([
      { status: 'in_progress', updatedAt: 7_000 },
    ]);
    service.stopTaskInbox();
  });

  test('non-first progress records work evidence without starting the task', async () => {
    const { mutation, facts } = projectionFacts();
    const service = trackerService(mutation, vi.fn().mockResolvedValue([]), { now: () => 5_000 });
    await service.startTaskInbox();
    createTaskChangeFeed(service).pushStatuses([acknowledged]);

    await service.handleAgentTurnProgress({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      isFirstForTurn: false,
    });

    expect(service.listTasksForRole('room-1', 'builder')).toMatchObject([
      { status: 'acknowledged' },
    ]);
    expect(
      service.getTaskWorkEvidence({ chatroomId: 'room-1', role: 'builder', taskId: 'task-1' })
    ).toMatchObject({ firstEvidenceAt: 5_000, lastEvidenceAt: 5_000 });
    await Promise.resolve();
    expect(facts).toEqual([]);
    service.stopTaskInbox();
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
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      snapshots,
      backend: {
        mutation: vi.fn().mockResolvedValue({ processed: true, cleared: true }),
        query: vi.fn().mockResolvedValueOnce([feedTask]).mockResolvedValue([]),
      },
    } as never);
    await service.startTaskInbox();
    snapshots.put({ ...key, snapshot: snapshotFor('task-deleted') });

    createTaskChangeFeed(service).pushStatuses([]);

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
    const service = createTaskService({
      sessionId: 'session-1',
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      configurationService: { get: () => undefined } as never,
      handoffRepository: createInMemoryTaskHandoffRepository(),
      snapshots,
      backend: {
        mutation: vi.fn().mockResolvedValue({ processed: true, cleared: true }),
        query: vi.fn().mockResolvedValueOnce([feedTask]).mockResolvedValue([]),
      },
    } as never);
    await service.startTaskInbox();
    snapshots.put({ ...key, snapshot: snapshotFor('task-revised') });

    createTaskChangeFeed(service).pushStatuses([{ ...feedTask, updatedAt: 5_000 }]);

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
    workEvidence: 0,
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
      workEvidence: 1,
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
      workEvidence: 0,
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

  test('returns the stored role entries and keeps other roles without a backend read', async () => {
    const query = vi.fn(async () => []);
    const service = rehydrateService(query);
    setLocalTasks(service, [
      activeTask({ taskId: 'task-pending', status: 'pending', updatedAt: 3_000 }),
      activeTask({ taskId: 'task-ack', status: 'acknowledged', updatedAt: 3_100 }),
      activeTask({
        taskId: 'task-planner',
        assignedTo: 'planner',
        agentConfig: { role: 'planner', machineId: 'machine-1' },
      }),
    ]);

    const statuses = await service.rehydrateRoleTasks({ chatroomId: 'room-1', role: 'Builder' });

    expect(query).not.toHaveBeenCalled();
    expect(statuses.map((task) => task.taskId)).toEqual(['task-pending', 'task-ack']);
    expect(service.listTasksForRole('room-1', 'builder')).toMatchObject([
      { taskId: 'task-pending', status: 'pending', updatedAt: 3_000 },
      { taskId: 'task-ack', status: 'acknowledged', updatedAt: 3_100 },
    ]);
    expect(service.listTasksForRole('room-1', 'planner')).toMatchObject([
      { taskId: 'task-planner' },
    ]);
    expect(
      service.debugState('room-1').roleScopedCounts.builder?.pendingTaskReconciliationTimers
    ).toBe(2);
    service.stopTaskInbox();
  });

  test('returns an empty list for a role with no stored tasks and leaves other roles intact', async () => {
    const service = rehydrateService(vi.fn(async () => []));
    setLocalTasks(service, [
      activeTask({
        taskId: 'task-planner',
        assignedTo: 'planner',
        agentConfig: { role: 'planner', machineId: 'machine-1' },
      }),
    ]);

    await expect(
      service.rehydrateRoleTasks({ chatroomId: 'room-1', role: 'builder' })
    ).resolves.toEqual([]);

    expect(service.listTasksForRole('room-1', 'planner')).toMatchObject([
      { taskId: 'task-planner' },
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
