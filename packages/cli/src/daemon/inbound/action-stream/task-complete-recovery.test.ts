/**
 * `task_complete` recovery — Regression Tests
 *
 * A `task_complete` action the local store cannot complete reconciles the task
 * mirror from the authoritative snapshot and retries once. The tests use the
 * real task service and command handler with a fake Convex client port.
 */
import { getFunctionName } from 'convex/server';
import { describe, expect, test, vi } from 'vitest';

import { api } from '../../../api.js';
import type { AssignedTask } from '../../domain/entities/assigned-task.js';
import { createMachineCommandHandler } from '../../domain/usecase/handle-machine-command.js';
import { createInMemoryTaskStateRepository } from '../../infrastructure/inbox/task-state-repository.js';
import {
  createInMemoryTaskHandoffRepository,
  createTaskService,
} from '../../services/task-service/index.js';

const MACHINE = 'machine-1';
const CHATROOM = 'room-1';
const ROLE = 'planner';
const TASK = 'task-1';
const CREATED_AT = 1_000;
const SNAPSHOT_REVISION = 2_000;
const BOOT_NOW = 5_000;

const LIST_ACTIVE_ENDPOINT = getFunctionName(api.daemon.taskStatus.listActive);
const PROJECTION_ENDPOINT = getFunctionName(api.daemon.taskProjection.apply);

function snapshotRow(): AssignedTask {
  return {
    taskId: TASK,
    chatroomId: CHATROOM,
    status: 'pending',
    assignedTo: ROLE,
    updatedAt: SNAPSHOT_REVISION,
    createdAt: CREATED_AT,
    agentConfig: { role: ROLE, machineId: MACHINE },
  };
}

function commandStreamEvent(commandId: string) {
  return {
    type: 'command.stream' as const,
    commandId,
    machineId: MACHINE,
    deadline: 999_999,
    timestamp: 3_000,
    command: { type: 'task_complete' as const, chatroomId: CHATROOM, role: ROLE, taskId: TASK },
  };
}

async function openService() {
  const repository = createInMemoryTaskStateRepository();
  const facts: Record<string, unknown>[] = [];
  let snapshot: AssignedTask[] = [];
  let now = BOOT_NOW;
  let listActiveCalls = 0;

  const backend = {
    mutation: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      if (getFunctionName(fn as never) === PROJECTION_ENDPOINT) {
        const batch = (args.facts as Record<string, unknown>[]) ?? [];
        facts.push(...batch);
        return { results: batch.map(() => 'applied') };
      }
      return { cleared: true, recorded: true, marked: true, processed: true };
    }),
    query: vi.fn(async (fn: unknown) => {
      if (getFunctionName(fn as never) === LIST_ACTIVE_ENDPOINT) {
        listActiveCalls += 1;
        return snapshot;
      }
      return [];
    }),
  };

  const service = createTaskService({
    sessionId: 'session-1',
    machineId: MACHINE,
    convexUrl: 'http://test:3210',
    configurationService: { get: () => undefined, state: () => 'absent' } as never,
    handoffRepository: createInMemoryTaskHandoffRepository(),
    taskStateRepository: repository,
    backend: { mutation: backend.mutation as never, query: backend.query as never },
    now: () => now,
  });
  await service.startTaskInbox();

  const handler = createMachineCommandHandler({
    dedupWindowMs: 60_000,
    getNativeDelivery: () => ({}) as never,
    drainCommandRuns: async () => undefined,
    evictStalePendingStops: () => undefined,
    requestStartAgent: {} as never,
    createRequestRestartAgentDeps: () => ({}) as never,
    taskComplete: {
      completeTask: (args) => service.completeTask(args),
      reconcileTasksFromBackend: () => service.reconcileTasksFromBackend(),
      log: () => undefined,
    },
    taskPromote: {
      requestPromotion: async () => ({ requested: false, reason: 'active_task_exists' }),
    } as never,
    teamSwitch: {} as never,
    agentWake: {} as never,
    ping: {} as never,
    workspace: {} as never,
    localAction: {} as never,
    gitClone: {} as never,
    projectRoots: {} as never,
    repositoryLedger: {} as never,
    machineBackups: {} as never,
    uploadMachineBackup: {} as never,
    capabilities: {} as never,
  });

  return {
    service,
    repository,
    handler,
    facts,
    setSnapshot: (rows: AssignedTask[]) => {
      snapshot = rows;
    },
    setNow: (value: number) => {
      now = value;
    },
    listActiveCalls: () => listActiveCalls,
  };
}

describe('task_complete recovery', () => {
  test('a missing row reconciles from the snapshot and completes on retry', async () => {
    const { service, handler, facts, setSnapshot } = await openService();
    setSnapshot([snapshotRow()]);

    await handler(commandStreamEvent('cmd-missing-row'));

    expect(service.taskInboxState.getForRole(CHATROOM, ROLE, TASK)?.status).toBe('completed');
    await service.flushTaskProjections();
    expect(facts).toEqual([
      expect.objectContaining({
        machineId: MACHINE,
        taskId: TASK,
        status: 'completed',
        assignedTo: ROLE,
        completedAt: BOOT_NOW,
      }),
    ]);
    service.stopTaskInbox();
  });

  test('a kept clean completed row reconciles and queues a new completed fact', async () => {
    const { service, repository, handler, facts, setSnapshot, setNow } = await openService();
    repository.upsert(snapshotRow());

    await handler(commandStreamEvent('cmd-first'));
    await service.flushTaskProjections();
    expect(facts).toHaveLength(1);
    expect(service.taskInboxState.getForRole(CHATROOM, ROLE, TASK)).toMatchObject({
      status: 'completed',
      updatedAt: BOOT_NOW,
    });

    setSnapshot([snapshotRow()]);
    setNow(6_000);
    await handler(commandStreamEvent('cmd-second'));
    await service.flushTaskProjections();

    expect(facts).toHaveLength(2);
    expect(facts[1]).toEqual(
      expect.objectContaining({
        taskId: TASK,
        status: 'completed',
        updatedAt: 6_000,
        completedAt: 6_000,
      })
    );
    expect(facts[1]?.updatedAt as number).toBeGreaterThan(facts[0]?.updatedAt as number);
    expect(service.taskInboxState.getForRole(CHATROOM, ROLE, TASK)).toMatchObject({
      status: 'completed',
      updatedAt: 6_000,
    });
    service.stopTaskInbox();
  });

  test('a missing row with an empty snapshot resolves, queues no fact, and dedups a repeated event', async () => {
    const { service, handler, facts, listActiveCalls } = await openService();
    const callsAfterBoot = listActiveCalls();

    await expect(handler(commandStreamEvent('cmd-missing'))).resolves.toBeUndefined();
    await service.flushTaskProjections();

    expect(facts).toEqual([]);
    expect(service.taskInboxState.getForRole(CHATROOM, ROLE, TASK)).toBeNull();
    expect(listActiveCalls()).toBe(callsAfterBoot + 1);

    await handler(commandStreamEvent('cmd-missing'));
    await service.flushTaskProjections();

    expect(facts).toEqual([]);
    expect(listActiveCalls()).toBe(callsAfterBoot + 1);
    service.stopTaskInbox();
  });
});
