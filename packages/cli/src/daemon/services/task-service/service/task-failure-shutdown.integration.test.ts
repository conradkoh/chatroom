/**
 * Failed turn → local release → daemon restart → bootstrap recovery, and a
 * daemon shutdown during a turn-failure backoff.
 *
 * Runs the real AgentWorkManager and TaskService over a durable SQLite task
 * store. A provider-failed turn releases the task locally after its backoff
 * and projects `pending`. After the daemon exits with another in-flight task
 * still in the store, the next boot recovers it through the local bootstrap
 * sweep. A shutdown fences native delivery first, so recovery releases a task
 * whose backoff timer was still armed. No backend release mutation runs.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getFunctionName } from 'convex/server';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { createTaskService, type TaskService } from './task-service.js';
import { api } from '../../../../api.js';
import type { AssignedTask } from '../../../domain/entities/assigned-task.js';
import type { TaskStateRepository } from '../../../infrastructure/inbox/task-state-repository.js';
import {
  AgentWorkManager,
  createAgentTaskStateService,
  createDurableActiveTaskStateStore,
} from '../../agent-process-service/index.js';
import type { AgentTaskStateService } from '../../service-interfaces.js';
import { createInMemoryTaskHandoffRepository } from '../infrastructure/repository/task-handoff-repository.js';
import { createTaskStateRepository } from '../infrastructure/repository/task-state-repository.js';

const MACHINE = 'machine-failure-restart';
const CHATROOM = 'room-failure-restart';
const ROLE = 'builder';
const CONFIG = { agentHarness: 'opencode-sdk', model: 'test-model', workingDir: '/work' };

function task(taskId: string): AssignedTask {
  return {
    taskId,
    chatroomId: CHATROOM,
    status: 'in_progress',
    assignedTo: ROLE,
    updatedAt: 2_000,
    createdAt: 1_000,
    agentConfig: { role: ROLE, machineId: MACHINE },
  };
}

function createBackend() {
  const listActiveName = getFunctionName(api.daemon.taskStatus.listActive);
  const projectionName = getFunctionName(api.daemon.taskProjection.apply);
  const releaseName = getFunctionName(api.tasks.releaseTaskAfterTurnFailure);
  const queryCalls: string[] = [];
  const mutationCalls: string[] = [];
  const releaseCalls: string[] = [];
  const projectionFacts: Record<string, unknown>[] = [];
  const backend = {
    query: vi.fn(async (fn: unknown) => {
      queryCalls.push(getFunctionName(fn as never));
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
      if (name === releaseName) {
        releaseCalls.push(String(args.taskId));
        return { released: true, status: 'pending', updatedAt: 3_000 };
      }
      return { cleared: true, recorded: true, marked: true, processed: true };
    }),
  };
  return { backend, queryCalls, mutationCalls, releaseCalls, projectionFacts, listActiveName };
}

/** A provider-failed turn event for one running slot. */
function failedTurnEvent(turnId: string) {
  return {
    chatroomId: CHATROOM,
    role: ROLE,
    pid: 101,
    harness: CONFIG.agentHarness,
    slot: {
      state: 'running',
      harnessSessionId: 'sess-1',
      nativeTurnPhase: 'turn_in_flight',
    },
    eventId: `event-${turnId}`,
    completion: {
      turnId,
      status: 'failed',
      source: 'provider.transport',
      error: 'rate limit exceeded',
    },
  } as never;
}

function createWorkManager(args: {
  taskService: TaskService;
  agentTaskState: AgentTaskStateService;
  backend: unknown;
}) {
  return new AgentWorkManager({
    configurationService: { get: () => CONFIG, state: () => 'ready' } as never,
    agentMgr: {
      getSlot: () => undefined,
      isStopRequested: () => false,
      resumeTurnForSlot: () => ({ pipe: () => undefined }),
      subscribeAgentStarted: () => () => undefined,
      subscribeAgentTurnEnded: () => () => undefined,
      subscribeAgentSessionLost: () => () => undefined,
      subscribeAgentTurnProgress: () => () => undefined,
    } as never,
    runSerializedForAgent: vi.fn(async () => {
      throw new Error('not used in this scenario');
    }) as never,
    acquireNativeDeliverySlot: vi.fn(async () => null) as never,
    sessionDeps: {
      sessionId: 'session-1',
      machineId: MACHINE,
      convexUrl: 'http://test:3210',
      backend: args.backend,
    } as never,
    machineId: MACHINE,
    taskInboxState: args.taskService.taskInboxState,
    agentTaskState: args.agentTaskState,
    taskService: args.taskService,
    resetProcessScope: vi.fn(async () => undefined),
    lifecycleOutbox: { enqueue: vi.fn(async () => ({ success: true })) },
  });
}

function openTaskService(
  repository: TaskStateRepository,
  backend: unknown
): { service: TaskService; agentTaskState: AgentTaskStateService } {
  const agentTaskState = createAgentTaskStateService(createDurableActiveTaskStateStore(repository));
  const service = createTaskService({
    sessionId: 'session-1',
    machineId: MACHINE,
    convexUrl: 'http://test:3210',
    configurationService: { get: () => CONFIG, state: () => 'ready' } as never,
    handoffRepository: createInMemoryTaskHandoffRepository(),
    taskStateRepository: repository,
    backend: backend as never,
  });
  return { service, agentTaskState };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('daemon task failure release and restart recovery', () => {
  test('a failed turn releases locally, projects pending once, and a restart recovers the remaining in-flight task', async () => {
    const logs = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const path = join(mkdtempSync(join(tmpdir(), 'task-failure-restart-')), 'task-state.sqlite');

    // ── First daemon: a provider failure releases task-1 after the backoff ──
    const firstRepository = createTaskStateRepository(path);
    firstRepository.replace([task('task-1'), task('task-2')]);
    const firstBackend = createBackend();
    const first = openTaskService(firstRepository, firstBackend.backend);
    first.agentTaskState.start({
      chatroomId: CHATROOM,
      role: ROLE,
      taskId: 'task-1',
    });
    const manager = createWorkManager({
      taskService: first.service,
      agentTaskState: first.agentTaskState,
      backend: firstBackend.backend,
    });

    vi.useFakeTimers();
    await manager.handleAgentTurnEnded(failedTurnEvent('turn-1'));
    expect(first.service.taskInboxState.getForRole(CHATROOM, ROLE, 'task-1')?.status).toBe(
      'in_progress'
    );
    await vi.advanceTimersByTimeAsync(6_000);
    await first.service.flushTaskProjections();

    expect(first.service.taskInboxState.getForRole(CHATROOM, ROLE, 'task-1')?.status).toBe(
      'pending'
    );
    expect(firstRepository.failureCount(`${CHATROOM}:${ROLE}:task-1`)).toBe(1);
    expect(firstBackend.projectionFacts).toEqual([
      expect.objectContaining({
        machineId: MACHINE,
        taskId: 'task-1',
        status: 'pending',
        assignedTo: ROLE,
      }),
    ]);
    expect(firstBackend.releaseCalls).toEqual([]);
    expect(firstBackend.mutationCalls).not.toContain(
      getFunctionName(api.tasks.releaseTaskAfterTurnFailure)
    );

    // The daemon exits abruptly; task-2 is still in flight in the durable store.
    vi.useRealTimers();
    manager.dispose();
    first.service.stopTaskInbox();
    firstRepository.close();

    // ── Second daemon: bootstrap recovery releases task-2 locally ───────────
    const secondBackend = createBackend();
    const secondRepository = createTaskStateRepository(path);
    const second = openTaskService(secondRepository, secondBackend.backend);
    await second.service.startTaskInbox();
    await second.service.flushTaskProjections();

    expect(
      second.service
        .listTasksForRole(CHATROOM, ROLE)
        .map((entry) => `${entry.taskId}:${entry.status}`)
        .sort()
    ).toEqual(['task-1:pending', 'task-2:pending']);
    expect(secondRepository.failureCount(`${CHATROOM}:${ROLE}:task-1`)).toBe(1);
    expect(secondBackend.projectionFacts).toEqual([
      expect.objectContaining({
        machineId: MACHINE,
        taskId: 'task-2',
        status: 'pending',
        assignedTo: ROLE,
      }),
    ]);
    expect(secondBackend.releaseCalls).toEqual([]);
    expect(secondBackend.mutationCalls).not.toContain(
      getFunctionName(api.tasks.releaseTaskAfterTurnFailure)
    );
    // The store is non-empty, so boot reads no backend status snapshot.
    expect(secondBackend.queryCalls).not.toContain(secondBackend.listActiveName);

    second.service.stopTaskInbox();
    secondRepository.close();
    logs.mockRestore();
    errors.mockRestore();
  });

  test('a shutdown during a turn-failure backoff releases the waiting task locally', async () => {
    const logs = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const path = join(mkdtempSync(join(tmpdir(), 'task-failure-backoff-')), 'task-state.sqlite');
    const repository = createTaskStateRepository(path);
    repository.replace([task('task-3')]);
    const backend = createBackend();
    const { service, agentTaskState } = openTaskService(repository, backend.backend);
    agentTaskState.start({ chatroomId: CHATROOM, role: ROLE, taskId: 'task-3' });
    const manager = createWorkManager({
      taskService: service,
      agentTaskState,
      backend: backend.backend,
    });

    vi.useFakeTimers();
    await manager.handleAgentTurnEnded(failedTurnEvent('turn-1'));
    expect(service.taskInboxState.getForRole(CHATROOM, ROLE, 'task-3')?.status).toBe('in_progress');

    // The shutdown fence disposes native delivery before the shutdown effect
    // runs automatic recovery. The armed backoff timer is cancelled and its
    // pending-release marker is cleared, so recovery releases the task.
    manager.dispose();
    await expect(service.recoverInFlightTasks({ mode: 'automatic' })).resolves.toEqual({
      released: 1,
      skipped: 0,
    });
    await service.flushTaskProjections();

    expect(repository.failureCount(`${CHATROOM}:${ROLE}:task-3`)).toBe(1);
    expect(service.taskInboxState.getForRole(CHATROOM, ROLE, 'task-3')?.status).toBe('pending');
    expect(backend.projectionFacts).toEqual([
      expect.objectContaining({
        machineId: MACHINE,
        taskId: 'task-3',
        status: 'pending',
        assignedTo: ROLE,
      }),
    ]);
    expect(backend.releaseCalls).toEqual([]);
    expect(backend.mutationCalls).not.toContain(
      getFunctionName(api.tasks.releaseTaskAfterTurnFailure)
    );

    vi.useRealTimers();
    service.stopTaskInbox();
    repository.close();
    logs.mockRestore();
    errors.mockRestore();
  });
});
