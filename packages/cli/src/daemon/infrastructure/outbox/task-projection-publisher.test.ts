import { describe, expect, test, vi } from 'vitest';

import { createTaskProjectionPublisher } from './task-projection-publisher.js';
import type { TaskProjectionFact } from '../../domain/entities/task-projection.js';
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
  test('drains pending facts in durable order and acknowledges each', async () => {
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
    expect(sent[0]?.order.sequence).toBeLessThan(sent[1]?.order.sequence ?? 0);
    expect(repository.listPendingProjections()).toEqual([]);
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
      expect(repository.listPendingProjections()).toHaveLength(2);
      expect(sent).toHaveLength(1);

      fail = false;
      await vi.advanceTimersByTimeAsync(10);

      expect(sent.map((fact) => fact.taskId)).toEqual(['task-1', 'task-1', 'task-2']);
      expect(repository.listPendingProjections()).toEqual([]);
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
    expect(repository.listPendingProjections()).toEqual([]);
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

    expect(repository.listPendingProjections()).toEqual([]);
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
    expect(repository.listPendingProjections()).toEqual([]);
    publisher.stop();
  });
});
