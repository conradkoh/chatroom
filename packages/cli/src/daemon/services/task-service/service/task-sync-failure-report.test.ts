/**
 * Daemon task-status sync failure reporting, end to end.
 *
 * The task service owns the real projection publisher and the real Convex
 * gateway adapter over a fake backend mutation double. A failed projection
 * reports to `daemon.taskStatus.recordSyncFailure`; a snapshot reconcile
 * clears the record with the tracked expectations once the local and Convex
 * statuses agree.
 */
import { getFunctionName } from 'convex/server';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { createTaskService, type TaskService } from './task-service.js';
import { api } from '../../../../api.js';
import type { AssignedTask } from '../../../domain/entities/assigned-task.js';
import type { TaskProjectionApplyResult } from '../../../domain/entities/task-projection.js';
import {
  createInMemoryTaskStateRepository,
  type TaskStateRepository,
} from '../../../infrastructure/inbox/task-state-repository.js';
import { createInMemoryTaskHandoffRepository } from '../infrastructure/repository/task-handoff-repository.js';

const CHATROOM = 'room-1';
const ROLE = 'builder';
const MACHINE = 'machine-1';
const TASK_ID = 'task-1';
const SESSION = 'session-1';
const CONVEX_URL = 'http://test:3210';
const REDELIVERY_KEY = `${CHATROOM}:${ROLE}:${TASK_ID}`;

const APPLY_ENDPOINT = getFunctionName(api.daemon.taskProjection.apply);
const RECORD_ENDPOINT = getFunctionName(api.daemon.taskStatus.recordSyncFailure);
const CLEAR_ENDPOINT = getFunctionName(api.daemon.taskStatus.clearSyncFailure);
const LIST_ACTIVE_ENDPOINT = getFunctionName(api.daemon.taskStatus.listActive);
const PRESENCE_ENDPOINT = getFunctionName(api.daemon.taskStatus.getTaskPresence);

function taskRow(overrides: Partial<AssignedTask> = {}): AssignedTask {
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

function createBackend(snapshot: () => readonly AssignedTask[] = () => []) {
  const state = {
    applyResult: 'applied' as TaskProjectionApplyResult,
    applyError: undefined as Error | undefined,
    recordError: undefined as Error | undefined,
    recordReplies: [] as { readonly recorded: boolean; readonly wait?: Promise<void> }[],
  };
  const mutationNames: string[] = [];
  const applyCalls: Record<string, unknown>[] = [];
  const recordCalls: Record<string, unknown>[] = [];
  const clearCalls: Record<string, unknown>[] = [];
  const backend = {
    mutation: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
      const name = getFunctionName(fn as never);
      mutationNames.push(name);
      if (name === APPLY_ENDPOINT) {
        const facts = (args.facts as Record<string, unknown>[]) ?? [];
        applyCalls.push(...facts);
        if (state.applyError !== undefined) throw state.applyError;
        return { results: facts.map(() => state.applyResult) };
      }
      if (name === RECORD_ENDPOINT) {
        recordCalls.push(args);
        if (state.recordError !== undefined) throw state.recordError;
        const reply = state.recordReplies.shift();
        if (reply?.wait !== undefined) await reply.wait;
        return { recorded: reply?.recorded ?? true };
      }
      if (name === CLEAR_ENDPOINT) {
        clearCalls.push(args);
        return { cleared: true };
      }
      return { cleared: true, recorded: true, marked: true, processed: true };
    }),
    query: vi.fn(async (fn: unknown) => {
      const name = getFunctionName(fn as never);
      if (name === LIST_ACTIVE_ENDPOINT) return snapshot();
      if (name === PRESENCE_ENDPOINT) return { exists: true };
      return [];
    }),
  };
  return { backend, state, mutationNames, applyCalls, recordCalls, clearCalls };
}

function createService(
  repository: TaskStateRepository,
  backend: ReturnType<typeof createBackend>['backend']
): TaskService {
  return createTaskService({
    sessionId: SESSION,
    machineId: MACHINE,
    convexUrl: CONVEX_URL,
    backend,
    configurationService: { get: () => undefined } as never,
    handoffRepository: createInMemoryTaskHandoffRepository(),
    taskStateRepository: repository,
    now: () => 1_000,
  });
}

/** Lets the ordered sync-failure write chain settle without advancing timers. */
async function flushMicrotasks(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

const services: TaskService[] = [];

afterEach(() => {
  for (const service of services.splice(0)) service.stopTaskInbox();
  vi.useRealTimers();
});

describe('task sync failure reporting', () => {
  test('a thrown send error reports retrying with a redacted summary and retries the pending fact', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const repository = createInMemoryTaskStateRepository();
    repository.replace([taskRow()]);
    const fake = createBackend();
    fake.state.applyError = new Error(`offline ${SESSION} ${CONVEX_URL}`);
    const service = createService(repository, fake.backend);
    services.push(service);

    service.claimTaskForDelivery({ chatroomId: CHATROOM, role: ROLE, taskId: TASK_ID });
    await service.flushTaskProjections();
    await flushMicrotasks();

    expect(repository.listPendingSync()).toHaveLength(1);
    expect(fake.recordCalls).toEqual([
      {
        sessionId: SESSION,
        machineId: MACHINE,
        taskId: TASK_ID,
        failure: {
          state: 'retrying',
          reason: 'send_error',
          error: 'Error: offline [redacted] [redacted]',
          attempts: 1,
          firstFailureAt: 10_000,
          lastAttemptAt: 10_000,
        },
        revision: 1_000,
        daemonStatus: 'acknowledged',
      },
    ]);

    // The retry timer resends the same fact; the accepted attempt writes no second report.
    fake.state.applyError = undefined;
    await vi.advanceTimersByTimeAsync(500);

    expect(repository.listPendingSync()).toEqual([]);
    expect(fake.applyCalls).toHaveLength(2);
    expect(fake.recordCalls).toHaveLength(1);
  });

  test('a second failed attempt increments attempts and keeps the first failure time', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(20_000);
    const repository = createInMemoryTaskStateRepository();
    repository.replace([taskRow()]);
    const fake = createBackend();
    fake.state.applyError = new Error('offline');
    const service = createService(repository, fake.backend);
    services.push(service);

    service.claimTaskForDelivery({ chatroomId: CHATROOM, role: ROLE, taskId: TASK_ID });
    await service.flushTaskProjections();
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(500);
    await flushMicrotasks();

    const failures = fake.recordCalls.map((call) => call.failure as Record<string, unknown>);
    expect(failures.map((failure) => failure.attempts)).toEqual([1, 2]);
    expect(failures.map((failure) => failure.firstFailureAt)).toEqual([20_000, 20_000]);
    expect(failures.map((failure) => failure.lastAttemptAt)).toEqual([20_000, 20_500]);
  });

  test('a failed report mutation leaves the outbox row pending and the retry scheduled', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(30_000);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const repository = createInMemoryTaskStateRepository();
      repository.replace([taskRow()]);
      const fake = createBackend();
      fake.state.applyError = new Error('offline');
      fake.state.recordError = new Error('report offline');
      const service = createService(repository, fake.backend);
      services.push(service);

      service.claimTaskForDelivery({ chatroomId: CHATROOM, role: ROLE, taskId: TASK_ID });
      await expect(service.flushTaskProjections()).resolves.toBeUndefined();
      await flushMicrotasks();

      expect(fake.recordCalls).toHaveLength(1);
      expect(repository.listPendingSync()).toHaveLength(1);
      const warnings = warn.mock.calls.map((args) => args.join(' ')).join('\n');
      expect(warnings).toContain('task sync-failure report failed');

      // The retry stays scheduled and drains when the backend accepts the fact.
      fake.state.applyError = undefined;
      await vi.advanceTimersByTimeAsync(500);

      expect(repository.listPendingSync()).toEqual([]);
      expect(fake.applyCalls).toHaveLength(2);
      expect(fake.recordCalls).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  test.each(['applied', 'duplicate'] as const)(
    'a %s result writes no report and sends no extra mutation',
    async (result) => {
      const repository = createInMemoryTaskStateRepository();
      repository.replace([taskRow()]);
      const fake = createBackend();
      fake.state.applyResult = result;
      const service = createService(repository, fake.backend);
      services.push(service);

      service.claimTaskForDelivery({ chatroomId: CHATROOM, role: ROLE, taskId: TASK_ID });
      await service.flushTaskProjections();
      await flushMicrotasks();

      expect(repository.listPendingSync()).toEqual([]);
      expect(fake.recordCalls).toEqual([]);
      expect(fake.clearCalls).toEqual([]);
      expect(fake.mutationNames).toEqual([APPLY_ENDPOINT]);
    }
  );

  test('a task_missing result writes no report and logs a warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const repository = createInMemoryTaskStateRepository();
      repository.replace([taskRow()]);
      const fake = createBackend();
      fake.state.applyResult = 'task_missing';
      const service = createService(repository, fake.backend);
      services.push(service);

      service.claimTaskForDelivery({ chatroomId: CHATROOM, role: ROLE, taskId: TASK_ID });
      await service.flushTaskProjections();
      await flushMicrotasks();

      expect(repository.listPendingSync()).toEqual([]);
      expect(fake.recordCalls).toEqual([]);
      const warnings = warn.mock.calls.map((args) => args.join(' ')).join('\n');
      expect(warnings).toContain('task projection target missing');
      expect(warnings).toContain('machine=machine-1');
      expect(warnings).toContain('task=task-1');
      expect(warnings).toContain('status=acknowledged');
      expect(warnings).toContain('revision=1000');
    } finally {
      warn.mockRestore();
    }
  });

  test('an argument validation throw reports failed invalid_fact and acknowledges the fact', async () => {
    const repository = createInMemoryTaskStateRepository();
    repository.replace([taskRow()]);
    const fake = createBackend();
    fake.state.applyError = new Error('ArgumentValidationError: bad fact');
    const service = createService(repository, fake.backend);
    services.push(service);

    service.claimTaskForDelivery({ chatroomId: CHATROOM, role: ROLE, taskId: TASK_ID });
    await service.flushTaskProjections();
    await flushMicrotasks();

    expect(repository.listPendingSync()).toEqual([]);
    expect(fake.recordCalls).toEqual([
      expect.objectContaining({
        taskId: TASK_ID,
        failure: expect.objectContaining({
          state: 'failed',
          reason: 'invalid_fact',
          attempts: 1,
          error: 'Error: ArgumentValidationError: bad fact',
        }),
      }),
    ]);
  });

  test('a stale result reports failed superseded, logs, and requests a snapshot reconcile', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(5_000);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const repository = createInMemoryTaskStateRepository();
      repository.replace([taskRow()]);
      const fake = createBackend(() => [taskRow({ status: 'acknowledged', updatedAt: 1_000 })]);
      fake.state.applyResult = 'stale';
      const service = createService(repository, fake.backend);
      services.push(service);

      service.claimTaskForDelivery({ chatroomId: CHATROOM, role: ROLE, taskId: TASK_ID });
      await service.flushTaskProjections();
      await flushMicrotasks();

      expect(repository.listPendingSync()).toEqual([]);
      expect(fake.recordCalls).toEqual([
        expect.objectContaining({
          taskId: TASK_ID,
          revision: 1_000,
          failure: expect.objectContaining({
            state: 'failed',
            reason: 'superseded',
            error: 'daemon.taskProjection.apply returned stale',
          }),
        }),
      ]);
      const warnings = warn.mock.calls.map((args) => args.join(' ')).join('\n');
      expect(warnings).toContain('task projection stale');
      expect(warnings).toContain('revision=1000');

      const listActiveCalls = () =>
        fake.backend.query.mock.calls.filter(
          ([fn]) => getFunctionName(fn as never) === LIST_ACTIVE_ENDPOINT
        );
      expect(listActiveCalls()).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(100);
      await flushMicrotasks();
      expect(listActiveCalls()).toHaveLength(1);
      expect(fake.clearCalls).toEqual([
        {
          sessionId: SESSION,
          machineId: MACHINE,
          taskId: TASK_ID,
          expectedReason: 'superseded',
          expectedFirstFailureAt: 5_000,
        },
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  test('a rejected result reports backend_rejected, reconciles, and clears with the tracked expectations', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(5_000);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const repository = createInMemoryTaskStateRepository();
      repository.replace([taskRow()]);
      repository.markRedeliveryExhausted(REDELIVERY_KEY);
      const fake = createBackend(() => [taskRow({ status: 'in_progress', updatedAt: 1_000 })]);
      fake.state.applyResult = 'rejected';
      const service = createService(repository, fake.backend);
      services.push(service);

      service.startTask({ chatroomId: CHATROOM, role: ROLE, taskId: TASK_ID });
      await service.flushTaskProjections();
      await flushMicrotasks();

      expect(repository.listPendingSync()).toEqual([]);
      expect(fake.recordCalls).toEqual([
        expect.objectContaining({
          taskId: TASK_ID,
          daemonStatus: 'in_progress',
          failure: {
            state: 'failed',
            reason: 'backend_rejected',
            error: 'daemon.taskProjection.apply returned rejected',
            attempts: 1,
            firstFailureAt: 5_000,
            lastAttemptAt: 5_000,
          },
        }),
      ]);

      await service.reconcileTasksFromBackend();
      await flushMicrotasks();

      expect(fake.clearCalls).toEqual([
        {
          sessionId: SESSION,
          machineId: MACHINE,
          taskId: TASK_ID,
          expectedReason: 'backend_rejected',
          expectedFirstFailureAt: 5_000,
        },
      ]);
      expect(fake.mutationNames.indexOf(RECORD_ENDPOINT)).toBeLessThan(
        fake.mutationNames.indexOf(CLEAR_ENDPOINT)
      );
    } finally {
      warn.mockRestore();
    }
  });

  test('a reconcile with no snapshot row does not clear the tracked failure', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(5_000);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const repository = createInMemoryTaskStateRepository();
      repository.replace([taskRow()]);
      const fake = createBackend(() => []);
      fake.state.applyResult = 'rejected';
      const service = createService(repository, fake.backend);
      services.push(service);

      service.startTask({ chatroomId: CHATROOM, role: ROLE, taskId: TASK_ID });
      await service.flushTaskProjections();
      await flushMicrotasks();

      await service.reconcileTasksFromBackend();
      await flushMicrotasks();

      expect(fake.recordCalls).toHaveLength(1);
      expect(fake.clearCalls).toEqual([]);
    } finally {
      warn.mockRestore();
      log.mockRestore();
    }
  });

  test('a failure the backend did not record stops tracking so reconcile sends no clear', async () => {
    const repository = createInMemoryTaskStateRepository();
    repository.replace([taskRow()]);
    const fake = createBackend(() => [taskRow({ status: 'acknowledged' })]);
    fake.state.applyResult = 'stale';
    fake.state.recordReplies.push({ recorded: false });
    const service = createService(repository, fake.backend);
    services.push(service);

    service.claimTaskForDelivery({ chatroomId: CHATROOM, role: ROLE, taskId: TASK_ID });
    await service.flushTaskProjections();
    await flushMicrotasks();

    expect(fake.recordCalls).toHaveLength(1);

    await service.reconcileTasksFromBackend();
    await flushMicrotasks();

    expect(fake.clearCalls).toEqual([]);
  });

  test('a recorded-false reply for an older failure keeps the newer failure tracked', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000);
      const repository = createInMemoryTaskStateRepository();
      repository.replace([taskRow()]);
      const fake = createBackend(() => [taskRow({ status: 'in_progress', updatedAt: 3_000 })]);
      let releaseFirstRecord!: () => void;
      const firstRecordWait = new Promise<void>((resolve) => {
        releaseFirstRecord = resolve;
      });
      fake.state.recordReplies.push({ recorded: false, wait: firstRecordWait }, { recorded: true });
      fake.state.applyResult = 'stale';
      const service = createService(repository, fake.backend);
      services.push(service);

      service.claimTaskForDelivery({ chatroomId: CHATROOM, role: ROLE, taskId: TASK_ID });
      await service.flushTaskProjections();

      vi.setSystemTime(2_000);
      service.startTask({ chatroomId: CHATROOM, role: ROLE, taskId: TASK_ID });
      await service.flushTaskProjections();

      releaseFirstRecord();
      await flushMicrotasks();
      expect(fake.recordCalls).toHaveLength(2);

      await service.reconcileTasksFromBackend();
      await flushMicrotasks();

      expect(fake.clearCalls).toEqual([
        {
          sessionId: SESSION,
          machineId: MACHINE,
          taskId: TASK_ID,
          expectedReason: 'superseded',
          expectedFirstFailureAt: 2_000,
        },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  test('a reconcile with a differing local status does not clear the tracked failure', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(5_000);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const repository = createInMemoryTaskStateRepository();
      repository.replace([taskRow()]);
      repository.markRedeliveryExhausted(REDELIVERY_KEY);
      // Older than the local in_progress row, so the reconciled local status stays in_progress.
      const fake = createBackend(() => [taskRow({ status: 'acknowledged', updatedAt: 900 })]);
      fake.state.applyResult = 'rejected';
      const service = createService(repository, fake.backend);
      services.push(service);

      service.startTask({ chatroomId: CHATROOM, role: ROLE, taskId: TASK_ID });
      await service.flushTaskProjections();
      await flushMicrotasks();

      await service.reconcileTasksFromBackend();
      await flushMicrotasks();

      expect(repository.getForRole(CHATROOM, ROLE, TASK_ID)?.status).toBe('in_progress');
      expect(fake.recordCalls).toHaveLength(1);
      expect(fake.clearCalls).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });
});
