/**
 * Durable task state across a daemon restart.
 *
 * The first daemon exits with in-flight work still in `task-state.sqlite`.
 * The next daemon boots from that closed store: tasks, attempts, and the
 * active marker restore, and the automatic bootstrap recovery releases the
 * in-flight task locally and queues one `pending` projection fact. No
 * backend release mutation runs.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getFunctionName } from 'convex/server';
import { describe, expect, test, vi } from 'vitest';

import { createTaskService } from './task-service.js';
import { api } from '../../../../api.js';
import type { AssignedTask } from '../../../domain/entities/assigned-task.js';
import type { TaskStateRepository } from '../../../infrastructure/inbox/task-state-repository.js';
import {
  createAgentTaskStateService,
  createDurableActiveTaskStateStore,
} from '../../agent-process-service/index.js';
import { createInMemoryTaskHandoffRepository } from '../infrastructure/repository/task-handoff-repository.js';
import { createTaskStateRepository } from '../infrastructure/repository/task-state-repository.js';

const MACHINE = 'machine-restart';
const CHATROOM = 'room-restart';
const ROLE = 'builder';

function task(taskId: string, status: AssignedTask['status'], updatedAt = 2_000): AssignedTask {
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
      if (name === projectionName) {
        const batch = (args.facts as Record<string, unknown>[]) ?? [];
        projectionFacts.push(...batch);
        return { results: batch.map(() => 'applied') };
      }
      return { recorded: true, cleared: true, marked: true, processed: true };
    }),
  };
  return { backend, queryCalls, projectionFacts, listActiveName };
}

function createDaemonTaskStore(
  repository: TaskStateRepository,
  backend: ReturnType<typeof createBackend>['backend']
) {
  const agentTaskState = createAgentTaskStateService(createDurableActiveTaskStateStore(repository));
  const service = createTaskService({
    sessionId: 'session-1',
    machineId: MACHINE,
    convexUrl: 'http://test:3210',
    configurationService: { get: () => undefined } as never,
    handoffRepository: createInMemoryTaskHandoffRepository(),
    taskStateRepository: repository,
    backend: backend as never,
  });
  return { repository, agentTaskState, service };
}

function openDaemonTaskStore(path: string, backend: ReturnType<typeof createBackend>['backend']) {
  return createDaemonTaskStore(createTaskStateRepository(path), backend);
}

describe('task state restart recovery', () => {
  test('a daemon boots from the closed task store and recovers in-flight work locally', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'task-state-restart-')), 'task-state.sqlite');
    const feed = [
      task('task-pending', 'pending'),
      task('task-inflight', 'in_progress'),
      task('task-parked', 'in_progress'),
      task('task-retry', 'pending'),
      task('task-ladder', 'pending'),
      task('task-removed', 'pending'),
    ];
    const firstBackend = createBackend({ feed: () => feed });
    const firstRepository = createTaskStateRepository(path);
    // Simulate a daemon that exited abruptly with these rows still in its store.
    firstRepository.replace(feed);
    const first = createDaemonTaskStore(firstRepository, firstBackend.backend);

    const scoped = { chatroomId: CHATROOM, role: ROLE };
    const parkedArgs = { ...scoped, taskId: 'task-parked' };
    const ladderArgs = { ...scoped, taskId: 'task-ladder' };

    await first.service.recordTurnFailure({ ...scoped, taskId: 'task-retry' });
    await first.service.recordTurnFailure({ ...scoped, taskId: 'task-retry' });

    await first.service.decideUncoveredTurnEnd({ ...parkedArgs, sessionKey: '1:a' });
    first.service.confirmNudgeSent({ ...parkedArgs, sessionKey: '1:a' });
    await first.service.decideUncoveredTurnEnd({ ...parkedArgs, sessionKey: '1:a' });
    await first.service.decideUncoveredTurnEnd({ ...parkedArgs, sessionKey: '2:b' });
    first.service.confirmNudgeSent({ ...parkedArgs, sessionKey: '2:b' });
    await first.service.decideUncoveredTurnEnd({ ...parkedArgs, sessionKey: '2:b' });

    await first.service.decideUncoveredTurnEnd({ ...ladderArgs, sessionKey: '1:a' });
    first.service.confirmNudgeSent({ ...ladderArgs, sessionKey: '1:a' });

    first.service.forgetStaleTask({ ...scoped, taskId: 'task-removed' });
    first.agentTaskState.start({ ...scoped, taskId: 'task-pending' });
    first.service.stopTaskInbox();
    first.repository.close();

    // The task was proven absent before the restart, so the authoritative feed
    // omits it; without tombstones a feed that still returns it re-adds it.
    const secondBackend = createBackend({
      feed: () => feed.filter((entry) => entry.taskId !== 'task-removed'),
    });
    const second = openDaemonTaskStore(path, secondBackend.backend);

    expect(
      second.service
        .listAllTasks()
        .map((entry) => entry.taskId)
        .sort()
    ).toEqual(['task-inflight', 'task-ladder', 'task-parked', 'task-pending', 'task-retry']);
    expect(second.agentTaskState.get({ chatroomId: CHATROOM, role: ROLE })).toEqual({
      chatroomId: CHATROOM,
      role: ROLE,
      taskId: 'task-pending',
    });
    expect(second.service.isRedeliveryExhausted(parkedArgs)).toBe(true);

    await second.service.startTaskInbox();

    // Boot reconciles the authoritative snapshot even over a non-empty store.
    expect(
      secondBackend.queryCalls.filter((name) => name === secondBackend.listActiveName)
    ).toHaveLength(1);
    expect(
      second.service.listTasksForRole(CHATROOM, ROLE).map((entry) => entry.taskId)
    ).not.toContain('task-removed');
    expect(
      second.service
        .listTasksForRole(CHATROOM, ROLE)
        .find((entry) => entry.taskId === 'task-inflight')?.status
    ).toBe('pending');
    await second.service.flushTaskProjections();
    expect(secondBackend.projectionFacts).toEqual([
      expect.objectContaining({
        machineId: MACHINE,
        taskId: 'task-inflight',
        status: 'pending',
        updatedAt: expect.any(Number),
        assignedTo: ROLE,
      }),
    ]);
    await expect(
      second.service.recordTurnFailure({ ...scoped, taskId: 'task-retry' })
    ).resolves.toEqual({ attempts: 3, parked: false });
    await expect(
      second.service.decideUncoveredTurnEnd({ ...ladderArgs, sessionKey: '1:a' })
    ).resolves.toEqual({ action: 'restart-session' });

    second.service.stopTaskInbox();
    second.repository.close();
  });
});
