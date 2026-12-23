import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getFunctionName } from 'convex/server';
import { describe, expect, test, vi } from 'vitest';

import { createTaskService } from './task-service.js';
import { api } from '../../../../api.js';
import type { AssignedTask } from '../../../domain/entities/assigned-task.js';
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

function createBackend(options: {
  feed: () => readonly AssignedTask[];
  release: (taskId: string) => unknown;
}) {
  const listActiveName = getFunctionName(api.daemon.taskStatus.listActive);
  const presenceName = getFunctionName(api.daemon.taskStatus.getTaskPresence);
  const releaseName = getFunctionName(api.tasks.releaseTaskAfterTurnFailure);
  const releaseCalls: string[] = [];
  const backend = {
    query: vi.fn(async (fn: unknown) => {
      const name = getFunctionName(fn as never);
      if (name === listActiveName) return options.feed();
      if (name === presenceName) return { exists: true };
      return [];
    }),
    mutation: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      const name = getFunctionName(fn as never);
      if (name === releaseName) {
        const taskId = String(args.taskId);
        releaseCalls.push(taskId);
        return options.release(taskId);
      }
      return { recorded: true, cleared: true, marked: true, processed: true };
    }),
  };
  return { backend, releaseCalls };
}

function createDaemonTaskStore(path: string, backend: ReturnType<typeof createBackend>) {
  const repository = createTaskStateRepository(path);
  const agentTaskState = createAgentTaskStateService(createDurableActiveTaskStateStore(repository));
  const service = createTaskService({
    sessionId: 'session-1',
    machineId: MACHINE,
    convexUrl: 'http://test:3210',
    configurationService: { get: () => undefined } as never,
    handoffRepository: createInMemoryTaskHandoffRepository(),
    taskStateRepository: repository,
    backend: backend.backend as never,
    lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
  });
  return { repository, agentTaskState, service };
}

describe('task state restart recovery', () => {
  test('a daemon boots from the closed task store and recovers in-flight work', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'task-state-restart-')), 'task-state.sqlite');
    const feed = [
      task('task-pending', 'pending'),
      task('task-inflight', 'in_progress'),
      task('task-parked', 'in_progress'),
      task('task-retry', 'pending'),
      task('task-ladder', 'pending'),
      task('task-removed', 'pending'),
    ];
    const firstBackend = createBackend({
      feed: () => feed,
      release: () => ({ released: false, status: 'in_progress', updatedAt: 2_000 }),
    });
    const first = createDaemonTaskStore(path, firstBackend);
    await first.service.startTaskInbox();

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

    const secondBackend = createBackend({
      feed: () => feed,
      release: () => ({ released: true, status: 'pending', updatedAt: 3_000 }),
    });
    const second = createDaemonTaskStore(path, secondBackend);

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

    expect(
      second.service.listTasksForRole(CHATROOM, ROLE).map((entry) => entry.taskId)
    ).not.toContain('task-removed');
    expect(secondBackend.releaseCalls).toEqual(['task-inflight']);
    expect(
      second.service
        .listTasksForRole(CHATROOM, ROLE)
        .find((entry) => entry.taskId === 'task-inflight')?.status
    ).toBe('pending');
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
