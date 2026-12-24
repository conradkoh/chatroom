/**
 * Daemon-owned task claim: local claim, one projection fact, and durable resend.
 *
 * The injector claims a pending task in the local store and the task service
 * publishes one acknowledged projection fact through the durable outbox. A
 * fact that the backend has not accepted stays in the store and resends after
 * a restart.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getFunctionName } from 'convex/server';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { createTaskService, type TaskService } from './task-service.js';
import { api } from '../../../../api.js';
import type { AssignedTask } from '../../../domain/entities/assigned-task.js';
import {
  createInMemoryTaskStateRepository,
  type TaskStateRepository,
} from '../../../infrastructure/inbox/task-state-repository.js';
import { createInMemoryTaskHandoffRepository } from '../infrastructure/repository/task-handoff-repository.js';
import { createTaskStateRepository } from '../infrastructure/repository/task-state-repository.js';

const CHATROOM = 'room-1';
const ROLE = 'builder';
const MACHINE = 'machine-1';
const TASK_ID = 'task-1';
const PROJECTION_ENDPOINT = getFunctionName(api.daemon.taskProjection.apply);

function pendingTask(overrides: Partial<AssignedTask> = {}): AssignedTask {
  return {
    taskId: TASK_ID,
    chatroomId: CHATROOM,
    status: 'pending',
    assignedTo: ROLE,
    updatedAt: 100,
    createdAt: 100,
    agentConfig: { role: ROLE, machineId: MACHINE },
    ...overrides,
  };
}

function createBackend(
  options: { failProjections?: () => boolean; feed?: () => readonly AssignedTask[] } = {}
) {
  const log: { facts: Record<string, unknown>[]; attempts: number } = { facts: [], attempts: 0 };
  const listActiveEndpoint = getFunctionName(api.daemon.taskStatus.listActive);
  const presenceEndpoint = getFunctionName(api.daemon.taskStatus.getTaskPresence);
  const backend = {
    mutation: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      if (getFunctionName(fn as never) === PROJECTION_ENDPOINT) {
        log.attempts += 1;
        if (options.failProjections?.()) throw new Error('offline');
        log.facts.push(...((args.facts as Record<string, unknown>[]) ?? []));
        return { results: ['applied'] };
      }
      return { cleared: true, recorded: true, processed: true, marked: true };
    }),
    query: vi.fn(async (fn: unknown) => {
      const name = getFunctionName(fn as never);
      if (name === listActiveEndpoint) return options.feed?.() ?? [];
      if (name === presenceEndpoint) return { exists: true };
      return [];
    }),
  };
  return { backend, log };
}

function createService(
  repository: TaskStateRepository,
  backend: ReturnType<typeof createBackend>['backend']
): TaskService {
  return createTaskService({
    sessionId: 'session-1',
    machineId: MACHINE,
    convexUrl: 'http://test:3210',
    backend,
    configurationService: { get: () => undefined } as never,
    handoffRepository: createInMemoryTaskHandoffRepository(),
    taskStateRepository: repository,
  });
}

const services: TaskService[] = [];

afterEach(() => {
  for (const service of services.splice(0)) service.stopTaskInbox();
});

describe('daemon-owned task claim projection', () => {
  test('claims locally and publishes one acknowledged fact without a backend claimTask call', async () => {
    const repository = createInMemoryTaskStateRepository();
    repository.replace([pendingTask()]);
    const { backend, log } = createBackend();
    const service = createService(repository, backend);
    services.push(service);

    service.claimTaskForDelivery({ chatroomId: CHATROOM, role: ROLE, taskId: TASK_ID });

    expect(repository.getForRole(CHATROOM, ROLE, TASK_ID)).toMatchObject({
      status: 'acknowledged',
    });
    await vi.waitFor(() => expect(log.facts).toHaveLength(1));
    const claimed = repository.getForRole(CHATROOM, ROLE, TASK_ID);
    expect(log.facts[0]).toMatchObject({
      machineId: MACHINE,
      taskId: TASK_ID,
      status: 'acknowledged',
      assignedTo: ROLE,
      updatedAt: claimed?.updatedAt,
    });
    expect(log.facts[0]?.updatedAt).toEqual(expect.any(Number));
    expect(repository.listPendingSync()).toEqual([]);
    const callNames = backend.mutation.mock.calls.map(([fn]) => getFunctionName(fn as never));
    expect(callNames).not.toContain('tasks:claimTask');
  });

  test('a second claim of an acknowledged task queues no second fact', async () => {
    const repository = createInMemoryTaskStateRepository();
    repository.replace([pendingTask()]);
    const { backend, log } = createBackend();
    const service = createService(repository, backend);
    services.push(service);

    service.claimTaskForDelivery({ chatroomId: CHATROOM, role: ROLE, taskId: TASK_ID });
    service.claimTaskForDelivery({ chatroomId: CHATROOM, role: ROLE, taskId: TASK_ID });

    await vi.waitFor(() => expect(log.facts).toHaveLength(1));
    expect(log.attempts).toBe(1);
  });

  test('a claim of a task missing from the local store fails the delivery', () => {
    const repository = createInMemoryTaskStateRepository();
    const { backend } = createBackend();
    const service = createService(repository, backend);
    services.push(service);

    expect(() =>
      service.claimTaskForDelivery({ chatroomId: CHATROOM, role: ROLE, taskId: TASK_ID })
    ).toThrow('task is not in the local task store');
  });

  test('a pending projection survives a restart and resends', async () => {
    const dbPath = join(mkdtempSync(join(tmpdir(), 'task-projection-')), 'task-state.sqlite');
    const firstRepository = createTaskStateRepository(dbPath);
    firstRepository.replace([pendingTask()]);
    let offline = true;
    const first = createBackend({ failProjections: () => offline });
    const firstService = createService(firstRepository, first.backend);

    firstService.claimTaskForDelivery({ chatroomId: CHATROOM, role: ROLE, taskId: TASK_ID });
    await vi.waitFor(() => expect(first.log.attempts).toBeGreaterThanOrEqual(1));
    expect(first.log.facts).toEqual([]);
    expect(firstRepository.listPendingSync()).toHaveLength(1);
    // Keep boot recovery from adding a pending fact; this case covers the resend only.
    firstRepository.markRedeliveryExhausted(`${CHATROOM}:${ROLE}:${TASK_ID}`);
    firstService.stopTaskInbox();
    firstRepository.close();

    // A new daemon process opens the same store and resends the pending fact.
    offline = false;
    const secondRepository = createTaskStateRepository(dbPath);
    const second = createBackend({ feed: () => [pendingTask()] });
    const secondService = createService(secondRepository, second.backend);
    services.push(secondService);

    await secondService.startTaskInbox();
    await vi.waitFor(() => expect(second.log.facts).toHaveLength(1));
    expect(second.log.facts[0]).toMatchObject({
      taskId: TASK_ID,
      status: 'acknowledged',
      updatedAt: expect.any(Number),
    });
    expect(secondRepository.listPendingSync()).toEqual([]);
    secondRepository.close();
  });
});
