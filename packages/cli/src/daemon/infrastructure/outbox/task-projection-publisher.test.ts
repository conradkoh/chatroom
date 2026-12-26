import { describe, expect, test, vi } from 'vitest';

import { createTaskProjectionPublisher } from './task-projection-publisher.js';
import type {
  TaskProjectionFact,
  TaskSyncFailureReport,
} from '../../domain/entities/task-projection.js';
import {
  createInMemoryTaskStateRepository,
  type TaskStateRepository,
} from '../inbox/task-state-repository.js';

function seedRepository(): TaskStateRepository {
  const repository = createInMemoryTaskStateRepository();
  for (const taskId of ['task-1', 'task-2']) {
    repository.upsert({
      taskId,
      chatroomId: 'room-1',
      status: 'pending',
      assignedTo: 'builder',
      updatedAt: 100,
      createdAt: 100,
      agentConfig: { role: 'builder', machineId: 'machine-1' },
    });
  }
  repository.claimTaskLocally({
    chatroomId: 'room-1',
    role: 'builder',
    taskId: 'task-1',
    occurredAt: 200,
  });
  repository.claimTaskLocally({
    chatroomId: 'room-1',
    role: 'builder',
    taskId: 'task-2',
    occurredAt: 200,
  });
  return repository;
}

describe('createTaskProjectionPublisher', () => {
  test('drains every pending task fact and acknowledges each', async () => {
    const repository = seedRepository();
    const sent: TaskProjectionFact[] = [];
    const publisher = createTaskProjectionPublisher({
      repository,
      machineId: 'machine-1',
      send: async (fact) => {
        sent.push(fact);
        return 'applied';
      },
    });

    await publisher.flushNow();

    expect(sent.map((fact) => fact.taskId)).toEqual(['task-1', 'task-2']);
    expect(sent.map((fact) => fact.updatedAt)).toEqual([200, 200]);
    expect(repository.listPendingSync()).toEqual([]);
    publisher.stop();
  });

  test('retries a failed send with backoff and resends the same fact', async () => {
    vi.useFakeTimers();
    try {
      const repository = seedRepository();
      const sent: TaskProjectionFact[] = [];
      let fail = true;
      const publisher = createTaskProjectionPublisher({
        repository,
        machineId: 'machine-1',
        retryDelayMs: 10,
        maxRetryDelayMs: 40,
        send: async (fact) => {
          sent.push(fact);
          if (fail) throw new Error('offline');
          return 'applied';
        },
      });

      await publisher.flushNow();
      expect(repository.listPendingSync()).toHaveLength(2);
      expect(sent).toHaveLength(1);

      fail = false;
      await vi.advanceTimersByTimeAsync(10);

      expect(sent.map((fact) => fact.taskId)).toEqual(['task-1', 'task-1', 'task-2']);
      expect(repository.listPendingSync()).toEqual([]);
      publisher.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  test('drops a fact the backend can never accept and drains the next one', async () => {
    const repository = seedRepository();
    const sent: TaskProjectionFact[] = [];
    const publisher = createTaskProjectionPublisher({
      repository,
      machineId: 'machine-1',
      send: async (fact) => {
        sent.push(fact);
        if (fact.taskId === 'task-1') throw new Error('ArgumentValidationError: bad fact');
        return 'stale';
      },
    });

    await publisher.flushNow();

    expect(sent.map((fact) => fact.taskId)).toEqual(['task-1', 'task-2']);
    expect(repository.listPendingSync()).toEqual([]);
    publisher.stop();
  });

  test('a terminal backend result acknowledges the fact', async () => {
    const repository = seedRepository();
    const publisher = createTaskProjectionPublisher({
      repository,
      machineId: 'machine-1',
      send: async () => 'task_missing',
    });

    await publisher.flushNow();

    expect(repository.listPendingSync()).toEqual([]);
    publisher.stop();
  });

  test('schedule flushes pending facts without an explicit flush', async () => {
    const repository = seedRepository();
    const sent = vi.fn(async () => 'applied' as const);
    const publisher = createTaskProjectionPublisher({
      repository,
      machineId: 'machine-1',
      send: sent,
    });

    publisher.schedule();

    await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
    expect(repository.listPendingSync()).toEqual([]);
    publisher.stop();
  });
});

describe('createTaskProjectionPublisher sync-failure reports', () => {
  test('reports a retrying send error with the attempt count and timestamps, then drains the retry', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000);
      const repository = seedRepository();
      const reports: TaskSyncFailureReport[] = [];
      let fail = true;
      const publisher = createTaskProjectionPublisher({
        repository,
        machineId: 'machine-1',
        retryDelayMs: 10,
        maxRetryDelayMs: 40,
        reportSyncFailure: (report) => reports.push(report),
        send: async () => {
          if (fail) throw new Error('offline');
          return 'applied';
        },
      });

      await publisher.flushNow();

      expect(repository.listPendingSync()).toHaveLength(2);
      expect(reports).toEqual([
        {
          taskId: 'task-1',
          revision: 200,
          daemonStatus: 'acknowledged',
          state: 'retrying',
          reason: 'send_error',
          error: 'Error: offline',
          attempts: 1,
          firstFailureAt: 1_000,
          lastAttemptAt: 1_000,
        },
      ]);

      fail = false;
      await vi.advanceTimersByTimeAsync(10);

      expect(repository.listPendingSync()).toEqual([]);
      expect(reports).toHaveLength(1);
      publisher.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  test('increments attempts and keeps firstFailureAt across retries of the same fact', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000);
      const repository = seedRepository();
      const reports: TaskSyncFailureReport[] = [];
      const publisher = createTaskProjectionPublisher({
        repository,
        machineId: 'machine-1',
        retryDelayMs: 10,
        maxRetryDelayMs: 40,
        reportSyncFailure: (report) => reports.push(report),
        send: async () => {
          throw new Error('offline');
        },
      });

      await publisher.flushNow();
      await vi.advanceTimersByTimeAsync(10);
      await vi.advanceTimersByTimeAsync(20);

      expect(reports.map((report) => report.attempts)).toEqual([1, 2, 3]);
      expect(reports.map((report) => report.firstFailureAt)).toEqual([1_000, 1_000, 1_000]);
      expect(reports.map((report) => report.lastAttemptAt)).toEqual([1_000, 1_010, 1_030]);
      publisher.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  test('redacts a session id and a deployment URL from a send error summary', async () => {
    const repository = seedRepository();
    const reports: TaskSyncFailureReport[] = [];
    const publisher = createTaskProjectionPublisher({
      repository,
      machineId: 'machine-1',
      retryDelayMs: 10,
      redactSecrets: ['session-secret', 'https://deploy.convex.cloud'],
      reportSyncFailure: (report) => reports.push(report),
      send: async () => {
        throw new Error('failed session-secret on https://deploy.convex.cloud');
      },
    });

    await publisher.flushNow();

    expect(reports[0]?.error).toBe('Error: failed [redacted] on [redacted]');
    publisher.stop();
  });

  test('reports invalid_fact when an argument validation error quarantines the fact', async () => {
    const repository = seedRepository();
    const reports: TaskSyncFailureReport[] = [];
    const sent: string[] = [];
    const publisher = createTaskProjectionPublisher({
      repository,
      machineId: 'machine-1',
      reportSyncFailure: (report) => reports.push(report),
      send: async (fact) => {
        sent.push(fact.taskId);
        if (fact.taskId === 'task-1') throw new Error('ArgumentValidationError: bad fact');
        return 'applied';
      },
    });

    await publisher.flushNow();

    expect(sent).toEqual(['task-1', 'task-2']);
    expect(reports).toEqual([
      expect.objectContaining({
        taskId: 'task-1',
        state: 'failed',
        reason: 'invalid_fact',
        attempts: 1,
        error: 'Error: ArgumentValidationError: bad fact',
      }),
    ]);
    expect(repository.listPendingSync()).toEqual([]);
    publisher.stop();
  });

  test('reports backend_rejected for a rejected result and acknowledges the fact', async () => {
    const repository = seedRepository();
    const reports: TaskSyncFailureReport[] = [];
    const publisher = createTaskProjectionPublisher({
      repository,
      machineId: 'machine-1',
      reportSyncFailure: (report) => reports.push(report),
      send: async (fact) => (fact.taskId === 'task-1' ? 'rejected' : 'applied'),
    });

    await publisher.flushNow();

    expect(reports).toEqual([
      expect.objectContaining({
        taskId: 'task-1',
        state: 'failed',
        reason: 'backend_rejected',
        error: 'daemon.taskProjection.apply returned rejected',
      }),
    ]);
    expect(repository.listPendingSync()).toEqual([]);
    publisher.stop();
  });

  test('reports superseded for a stale result and acknowledges the fact', async () => {
    const repository = seedRepository();
    const reports: TaskSyncFailureReport[] = [];
    const publisher = createTaskProjectionPublisher({
      repository,
      machineId: 'machine-1',
      reportSyncFailure: (report) => reports.push(report),
      send: async (fact) => (fact.taskId === 'task-1' ? 'stale' : 'applied'),
    });

    await publisher.flushNow();

    expect(reports).toEqual([
      expect.objectContaining({
        taskId: 'task-1',
        state: 'failed',
        reason: 'superseded',
        error: 'daemon.taskProjection.apply returned stale',
      }),
    ]);
    expect(repository.listPendingSync()).toEqual([]);
    publisher.stop();
  });

  test.each(['applied', 'duplicate', 'task_missing'] as const)(
    'writes no report for a %s result',
    async (result) => {
      const repository = seedRepository();
      const report = vi.fn();
      const publisher = createTaskProjectionPublisher({
        repository,
        machineId: 'machine-1',
        reportSyncFailure: report,
        send: async () => result,
      });

      await publisher.flushNow();

      expect(report).not.toHaveBeenCalled();
      expect(repository.listPendingSync()).toEqual([]);
      publisher.stop();
    }
  );

  test('a throwing report callback leaves the outbox row pending, keeps the retry, and does not throw', async () => {
    vi.useFakeTimers();
    try {
      const repository = seedRepository();
      const onError = vi.fn();
      let fail = true;
      const publisher = createTaskProjectionPublisher({
        repository,
        machineId: 'machine-1',
        retryDelayMs: 10,
        maxRetryDelayMs: 40,
        onError,
        reportSyncFailure: () => {
          throw new Error('report boom');
        },
        send: async () => {
          if (fail) throw new Error('offline');
          return 'applied';
        },
      });

      await expect(publisher.flushNow()).resolves.toBeUndefined();

      expect(repository.listPendingSync()).toHaveLength(2);
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'report boom' }));

      fail = false;
      await vi.advanceTimersByTimeAsync(10);

      expect(repository.listPendingSync()).toEqual([]);
      publisher.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  test('a newer revision for the same task resets attempts and firstFailureAt', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(5_000);
      const reports: TaskSyncFailureReport[] = [];
      const revisionFact = (updatedAt: number): TaskProjectionFact => ({
        machineId: 'machine-1',
        taskId: 'task-1',
        status: 'acknowledged',
        updatedAt,
      });
      let pending: TaskProjectionFact[] = [revisionFact(100)];
      let sendCount = 0;
      const publisher = createTaskProjectionPublisher({
        repository: {
          listPendingSync: () => pending,
          acknowledgeSync: (taskId, revision) => {
            pending = pending.filter(
              (fact) => fact.taskId !== taskId || fact.updatedAt !== revision
            );
          },
        },
        machineId: 'machine-1',
        retryDelayMs: 10,
        maxRetryDelayMs: 40,
        reportSyncFailure: (report) => reports.push(report),
        send: async () => {
          sendCount += 1;
          if (sendCount <= 2) throw new Error('offline');
          return 'applied';
        },
      });

      await publisher.flushNow();

      pending = [revisionFact(200)];
      vi.setSystemTime(6_000);
      await vi.advanceTimersByTimeAsync(10);
      await vi.advanceTimersByTimeAsync(20);

      expect(
        reports.map((report) => ({
          revision: report.revision,
          attempts: report.attempts,
          firstFailureAt: report.firstFailureAt,
        }))
      ).toEqual([
        { revision: 100, attempts: 1, firstFailureAt: 5_000 },
        { revision: 200, attempts: 1, firstFailureAt: 6_010 },
      ]);
      expect(pending).toEqual([]);
      publisher.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  test('a newer local revision replaces the pending sync and the retry sends the current state', async () => {
    vi.useFakeTimers();
    try {
      const repository = seedRepository();
      const sent: TaskProjectionFact[] = [];
      let fail = true;
      const publisher = createTaskProjectionPublisher({
        repository,
        machineId: 'machine-1',
        retryDelayMs: 10,
        maxRetryDelayMs: 40,
        send: async (fact) => {
          sent.push(fact);
          if (fail) throw new Error('offline');
          return 'applied';
        },
      });

      await publisher.flushNow();
      expect(sent).toHaveLength(1);

      repository.startTaskLocally({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        occurredAt: 300,
      });
      fail = false;
      await publisher.flushNow();

      expect(
        sent.map((fact) => ({
          taskId: fact.taskId,
          status: fact.status,
          updatedAt: fact.updatedAt,
        }))
      ).toEqual([
        { taskId: 'task-1', status: 'acknowledged', updatedAt: 200 },
        { taskId: 'task-1', status: 'in_progress', updatedAt: 300 },
        { taskId: 'task-2', status: 'acknowledged', updatedAt: 200 },
      ]);
      expect(repository.listPendingSync()).toEqual([]);
      publisher.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  test('an acknowledgement for an older revision leaves a newer dirty row', async () => {
    const repository = createInMemoryTaskStateRepository();
    repository.upsert({
      taskId: 'task-1',
      chatroomId: 'room-1',
      status: 'pending',
      assignedTo: 'builder',
      updatedAt: 100,
      createdAt: 100,
      agentConfig: { role: 'builder', machineId: 'machine-1' },
    });
    repository.claimTaskLocally({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      occurredAt: 200,
    });
    repository.startTaskLocally({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      occurredAt: 300,
    });

    repository.acknowledgeSync('task-1', 200);
    const pending = repository.listPendingSync();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ taskId: 'task-1', status: 'in_progress', updatedAt: 300 });

    repository.acknowledgeSync('task-1', 300);
    expect(repository.listPendingSync()).toEqual([]);
  });

  test('reports each fact separately when a terminal result drains the queue', async () => {
    const repository = seedRepository();
    const reports: TaskSyncFailureReport[] = [];
    const publisher = createTaskProjectionPublisher({
      repository,
      machineId: 'machine-1',
      reportSyncFailure: (report) => reports.push(report),
      send: async (fact) => (fact.taskId === 'task-1' ? 'rejected' : 'stale'),
    });

    await publisher.flushNow();

    expect(reports.map((report) => [report.taskId, report.attempts, report.reason])).toEqual([
      ['task-1', 1, 'backend_rejected'],
      ['task-2', 1, 'superseded'],
    ]);
    publisher.stop();
  });
});
