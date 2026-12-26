/**
 * Boot snapshot reconciliation for an upgrade with in-flight tasks.
 *
 * A daemon that upgrades from the pre-stream stack has an empty durable task
 * store while the backend still holds in-flight tasks. The first boot seeds
 * the store from the authoritative snapshot query
 * (`daemon.taskStatus.listActive`) so no in-flight task is lost. A later boot
 * always reconciles the snapshot again; reconciling the same task is a no-op,
 * so the task is not delivered twice. The stream then updates the same task
 * entry without duplicating it.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getFunctionName } from 'convex/server';
import { describe, expect, test, vi } from 'vitest';

import { createTaskService } from './task-service.js';
import { api } from '../../../../api.js';
import { createTaskChangeFeed } from '../../../action-stream/domain/usecase/test-fixtures/task-change-feed.js';
import type { AssignedTask } from '../../../domain/entities/assigned-task.js';
import { createInMemoryTaskHandoffRepository } from '../infrastructure/repository/task-handoff/index.js';
import { createTaskStateRepository } from '../infrastructure/repository/task-state/index.js';

const MACHINE = 'machine-first-boot';
const CHATROOM = 'room-first-boot';
const ROLE = 'builder';

function inFlightTask(
  taskId: string,
  status: AssignedTask['status'],
  updatedAt = 2_000
): AssignedTask {
  return {
    taskId,
    chatroomId: CHATROOM,
    status,
    assignedTo: ROLE,
    updatedAt,
    createdAt: 1_000,
    agentConfig: { role: ROLE, machineId: MACHINE },
  };
}

function createBackend(options: { feed?: () => readonly AssignedTask[] } = {}) {
  const listActiveName = getFunctionName(api.daemon.taskStatus.listActive);
  const presenceName = getFunctionName(api.daemon.taskStatus.getTaskPresence);
  const projectionName = getFunctionName(api.daemon.taskProjection.apply);
  const queryCalls: string[] = [];
  const mutationCalls: string[] = [];
  const projectionFacts: Record<string, unknown>[] = [];
  const backend = {
    query: vi.fn(async (fn: unknown) => {
      const name = getFunctionName(fn as never);
      queryCalls.push(name);
      if (name === listActiveName) return options.feed?.() ?? [];
      if (name === presenceName) return { exists: true };
      return [];
    }),
    mutation: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      const name = getFunctionName(fn as never);
      mutationCalls.push(name);
      if (name === projectionName) {
        const batch = (args.facts as Record<string, unknown>[]) ?? [];
        projectionFacts.push(...batch);
        return { results: batch.map(() => 'applied') };
      }
      return { cleared: true, recorded: true, marked: true, processed: true };
    }),
  };
  return { backend, queryCalls, mutationCalls, projectionFacts, listActiveName, projectionName };
}

function openService(
  repository: ReturnType<typeof createTaskStateRepository>,
  backend: ReturnType<typeof createBackend>['backend']
) {
  return createTaskService({
    sessionId: 'session-1',
    machineId: MACHINE,
    convexUrl: 'http://test:3210',
    configurationService: { get: () => undefined, state: () => 'absent' } as never,
    handoffRepository: createInMemoryTaskHandoffRepository(),
    taskStateRepository: repository,
    backend: backend as never,
  });
}

describe('first-boot task seed on upgrade', () => {
  test('seeds an in-flight task once, releases it locally, and claims it without loss', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'task-first-boot-')), 'task-state.sqlite');
    const feed = [inFlightTask('task-inflight', 'in_progress')];
    const first = createBackend({ feed: () => feed });
    const firstRepository = createTaskStateRepository(path);
    const service = openService(firstRepository, first.backend);

    await service.startTaskInbox();
    await service.flushTaskProjections();

    // The empty store seeded once from the legacy snapshot query.
    expect(first.queryCalls.filter((name) => name === first.listActiveName)).toHaveLength(1);
    expect(service.listTasksForRole(CHATROOM, ROLE)).toMatchObject([
      { taskId: 'task-inflight', status: 'pending' },
    ]);
    // One pending projection: the in-flight task was released once, not lost.
    expect(first.projectionFacts).toEqual([
      expect.objectContaining({
        machineId: MACHINE,
        taskId: 'task-inflight',
        status: 'pending',
        assignedTo: ROLE,
      }),
    ]);
    expect(first.projectionFacts).toHaveLength(1);
    // No legacy backend mutation ran; only the single projection writer was called.
    expect(first.mutationCalls.filter((name) => name !== first.projectionName)).toEqual([]);

    // The daemon claims the seeded task locally and projects acknowledged once.
    service.claimTaskForDelivery({ chatroomId: CHATROOM, role: ROLE, taskId: 'task-inflight' });
    await service.flushTaskProjections();
    const acknowledged = first.projectionFacts.filter((fact) => fact.status === 'acknowledged');
    expect(acknowledged).toHaveLength(1);
    expect(acknowledged[0]).toMatchObject({
      machineId: MACHINE,
      taskId: 'task-inflight',
      status: 'acknowledged',
      assignedTo: ROLE,
    });

    service.stopTaskInbox();
    firstRepository.close();
  });

  test('a second boot over the seeded store reconciles the snapshot without duplicating or re-delivering the task', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'task-first-boot-restart-')), 'task-state.sqlite');
    const feed = [inFlightTask('task-inflight', 'in_progress')];

    // First boot after upgrade: seed + one pending projection.
    const first = createBackend({ feed: () => feed });
    const firstRepository = createTaskStateRepository(path);
    const firstService = openService(firstRepository, first.backend);
    await firstService.startTaskInbox();
    await firstService.flushTaskProjections();
    expect(first.projectionFacts).toHaveLength(1);
    firstService.stopTaskInbox();
    firstRepository.close();

    // Second boot: the store is non-empty, but boot still reconciles the
    // authoritative snapshot; the same task is a no-op with no second projection.
    const second = createBackend({ feed: () => feed });
    const secondRepository = createTaskStateRepository(path);
    const secondService = openService(secondRepository, second.backend);
    await secondService.startTaskInbox();
    await secondService.flushTaskProjections();

    expect(second.queryCalls.filter((name) => name === second.listActiveName)).toHaveLength(1);
    expect(second.projectionFacts).toEqual([]);
    expect(secondService.listTasksForRole(CHATROOM, ROLE)).toMatchObject([
      { taskId: 'task-inflight', status: 'pending' },
    ]);

    // A later stream change updates the same entry; it never duplicates the task.
    const current = secondService.listTasksForRole(CHATROOM, ROLE)[0];
    if (!current) throw new Error('expected the seeded task');
    const updated = { ...current, updatedAt: current.updatedAt + 1_000 };
    createTaskChangeFeed(secondService).pushStatuses([updated]);
    await vi.waitFor(() =>
      expect(secondService.listTasksForRole(CHATROOM, ROLE)).toMatchObject([
        { taskId: 'task-inflight', status: 'pending', updatedAt: updated.updatedAt },
      ])
    );
    expect(secondService.listAllTasks()).toHaveLength(1);

    secondService.stopTaskInbox();
    secondRepository.close();
  });
});
