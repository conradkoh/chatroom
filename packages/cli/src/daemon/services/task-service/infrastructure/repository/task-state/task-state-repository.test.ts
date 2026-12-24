import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { describe, expect, test } from 'vitest';

import { createTaskStateRepository } from './task-state-repository.js';
import type { AssignedTask } from '../../../../../domain/entities/assigned-task.js';
import {
  createInMemoryTaskStateRepository,
  type TaskStateRepository,
} from '../../../../../infrastructure/inbox/task-state-repository.js';

function task(
  taskId: string,
  role = 'builder',
  overrides: Partial<AssignedTask> = {}
): AssignedTask {
  return {
    taskId,
    chatroomId: 'room-1',
    status: 'pending',
    assignedTo: role,
    updatedAt: 100,
    createdAt: 10,
    agentConfig: { role, machineId: 'machine-1' },
    ...overrides,
  };
}

function tempDbPath(): string {
  return join(mkdtempSync(join(tmpdir(), 'task-state-')), 'task-state.sqlite');
}

/** Inserts one raw stored task row, including a status the active-only store rejects. */
function seedStoredTaskRow(
  path: string,
  row: { taskId: string; role: string; chatroomId: string; taskJson: string }
): void {
  const db = new DatabaseSync(path);
  db.prepare(
    'INSERT INTO task_state_tasks (task_id, role, chatroom_id, task_json) VALUES (?, ?, ?, ?)'
  ).run(row.taskId, row.role, row.chatroomId, row.taskJson);
  db.close();
}

describe('TaskStateRepository', () => {
  const adapters: [string, () => TaskStateRepository][] = [
    ['SQLite', () => createTaskStateRepository(tempDbPath())],
    ['in-memory', () => createInMemoryTaskStateRepository()],
  ];

  test.each(adapters)('%s stores tasks and filters by chatroom and role', (_name, make) => {
    const repository = make();
    repository.upsert(task('task-1'));
    repository.upsert(task('task-2', 'planner'));
    repository.upsert(task('other-room', 'builder', { chatroomId: 'room-2' }));

    expect(repository.getForRole('room-1', 'BUILDER', 'task-1')?.taskId).toBe('task-1');
    expect(repository.getForRole('room-2', 'builder', 'task-1')).toBeNull();
    expect(repository.listForRole('room-1', 'builder').map((row) => row.taskId)).toEqual([
      'task-1',
    ]);
    expect(repository.listForRole('room-1', 'planner').map((row) => row.taskId)).toEqual([
      'task-2',
    ]);
    expect(repository.listAll()).toHaveLength(3);
    repository.close();
  });

  test.each(adapters)('%s tombstones removed tasks and blocks stale rows', (_name, make) => {
    const repository = make();
    repository.upsert(task('task-1', 'builder', { updatedAt: 100 }));

    expect(repository.remove('room-1', 'builder', 'task-1', 100)).toBe(true);
    expect(repository.getForRole('room-1', 'builder', 'task-1')).toBeNull();
    expect(repository.upsert(task('task-1', 'builder', { updatedAt: 99 }))).toBe('tombstoned');
    expect(repository.upsert(task('task-1', 'builder', { updatedAt: 100 }))).toBe('tombstoned');
    expect(repository.upsert(task('task-1', 'builder', { updatedAt: 101 }))).toBe('applied');
    repository.close();
  });

  test.each(adapters)('%s clearStreamState clears tasks and tombstones', (_name, make) => {
    const repository = make();
    repository.upsert(task('task-1', 'builder', { updatedAt: 100 }));
    repository.remove('room-1', 'builder', 'task-1', 100);
    repository.upsert(task('task-2', 'builder', { updatedAt: 100 }));

    repository.clearStreamState();

    expect(repository.listAll()).toEqual([]);
    // A replayed stream row is not blocked by a tombstone from the old stream.
    expect(repository.upsert(task('task-1', 'builder', { updatedAt: 100 }))).toBe('applied');
    repository.close();
  });

  test.each(adapters)('%s refuses a stale status patch', (_name, make) => {
    const repository = make();
    repository.upsert(task('task-1', 'builder', { status: 'in_progress', updatedAt: 200 }));

    expect(repository.markStatus('room-1', 'builder', 'task-1', 'pending', 100)).toBe(false);
    expect(repository.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
      status: 'in_progress',
      updatedAt: 200,
    });
    expect(repository.markStatus('room-1', 'builder', 'task-1', 'pending', 200)).toBe(true);
    repository.close();
  });

  test.each(adapters)('%s reconciles and replaces role snapshots', (_name, make) => {
    const repository = make();
    repository.replace([
      task('stale', 'builder', { updatedAt: 1 }),
      task('kept', 'builder', { updatedAt: 1 }),
      task('planner-task', 'planner', { updatedAt: 1 }),
    ]);
    expect(repository.isInitialized()).toBe(true);

    repository.reconcileStatuses([
      task('kept', 'builder', { status: 'acknowledged', updatedAt: 2 }),
      task('rehydrated', 'builder', { updatedAt: 3 }),
    ]);

    expect(repository.getForRole('room-1', 'builder', 'stale')).toBeNull();
    expect(repository.getForRole('room-1', 'builder', 'kept')).toMatchObject({
      status: 'acknowledged',
      updatedAt: 2,
    });
    expect(repository.getForRole('room-1', 'builder', 'rehydrated')).toMatchObject({
      updatedAt: 3,
    });
    expect(repository.getForRole('room-1', 'planner', 'planner-task')).toBeNull();
    expect(repository.upsert(task('stale', 'builder', { updatedAt: 1 }))).toBe('tombstoned');

    repository.upsert(task('planner-task', 'planner', { updatedAt: 5 }));
    repository.replaceRole('room-1', 'builder', [task('rehydrated', 'builder', { updatedAt: 4 })]);
    expect(repository.listForRole('room-1', 'builder').map((row) => row.taskId)).toEqual([
      'rehydrated',
    ]);
    expect(repository.getForRole('room-1', 'builder', 'kept')).toBeNull();

    repository.clearRole('room-1', 'BUILDER');
    expect(repository.listForRole('room-1', 'builder')).toEqual([]);
    expect(repository.getForRole('room-1', 'planner', 'planner-task')).toMatchObject({
      taskId: 'planner-task',
    });
    repository.close();
  });

  test.each(adapters)('%s stores attempts and the active-task marker', (_name, make) => {
    const repository = make();
    const key = 'room-1:builder:task-1';

    expect(repository.failureCount(key)).toBeUndefined();
    expect(repository.recordFailedTurn(key)).toBe(1);
    expect(repository.recordFailedTurn(key)).toBe(2);
    expect(repository.failureCount(key)).toBe(2);

    repository.setLadderEntry(key, { nudgedSessionKey: '1:a', sessionRestarts: 1 });
    expect(repository.ladderEntry(key)).toEqual({ nudgedSessionKey: '1:a', sessionRestarts: 1 });
    repository.clearLadderEntry(key);
    expect(repository.ladderEntry(key)).toBeUndefined();
    expect(repository.failureCount(key)).toBe(2);

    repository.markRedeliveryExhausted(key);
    expect(repository.isRedeliveryExhausted(key)).toBe(true);
    expect(repository.listAttempts()).toEqual([{ key, failures: 2, parked: true }]);

    repository.clearFailureCount(key);
    expect(repository.failureCount(key)).toBe(0);
    repository.clearRedeliveryExhausted(key);
    expect(repository.listAttempts()).toEqual([]);

    repository.setLadderEntry(key, { sessionRestarts: 0 });
    repository.clearAttemptsWithPrefix('room-1:builder:');
    expect(repository.listAttempts()).toEqual([]);

    repository.startActiveTask({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      startedAt: 5,
    });
    expect(repository.getActiveTask('room-1', 'BUILDER')).toMatchObject({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      startedAt: 5,
    });
    expect(repository.clearActiveTask('room-1', 'builder')).toBe(true);
    expect(repository.clearActiveTask('room-1', 'builder')).toBe(false);
    expect(repository.getActiveTask('room-1', 'builder')).toBeUndefined();

    repository.startActiveTask({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      startedAt: 5,
    });
    expect(repository.clearAllActiveTasks()).toBe(1);
    expect(repository.getActiveTask('room-1', 'builder')).toBeUndefined();
    repository.close();
  });

  test('SQLite restores tasks, tombstones, attempts, and markers after a restart', () => {
    const path = tempDbPath();
    const first = createTaskStateRepository(path);
    first.replace([task('task-kept', 'builder', { updatedAt: 200 })]);
    first.remove('room-1', 'builder', 'task-removed', 500);
    first.recordFailedTurn('room-1:builder:task-retry');
    first.recordFailedTurn('room-1:builder:task-retry');
    first.setLadderEntry('room-1:builder:task-retry', {
      nudgedSessionKey: '2:b',
      sessionRestarts: 1,
    });
    first.markRedeliveryExhausted('room-1:builder:task-parked');
    first.startActiveTask({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-kept',
      startedAt: 7,
    });
    first.close();
    first.close();

    const second = createTaskStateRepository(path);
    expect(second.isInitialized()).toBe(true);
    expect(second.listAll()).toEqual([task('task-kept', 'builder', { updatedAt: 200 })]);
    expect(second.upsert(task('task-removed', 'builder', { updatedAt: 500 }))).toBe('tombstoned');
    expect(second.upsert(task('task-removed', 'builder', { updatedAt: 501 }))).toBe('applied');
    expect(second.failureCount('room-1:builder:task-retry')).toBe(2);
    expect(second.ladderEntry('room-1:builder:task-retry')).toEqual({
      nudgedSessionKey: '2:b',
      sessionRestarts: 1,
    });
    expect(second.isRedeliveryExhausted('room-1:builder:task-parked')).toBe(true);
    expect(second.getActiveTask('room-1', 'builder')).toMatchObject({
      taskId: 'task-kept',
      startedAt: 7,
    });
    second.close();
  });

  test('SQLite rejects a stored task row that matches no task contract', () => {
    const path = tempDbPath();
    createTaskStateRepository(path).close();
    const db = new DatabaseSync(path);
    db.prepare(
      'INSERT INTO task_state_tasks (task_id, role, chatroom_id, task_json) VALUES (?, ?, ?, ?)'
    ).run('task-bad', 'builder', 'room-1', '{"taskId":"task-bad"}');
    db.close();

    const repository = createTaskStateRepository(path);
    expect(() => repository.listAll()).toThrow('Invalid task state task_json');
    repository.close();
  });

  test.each(['completed', 'closed'])('SQLite repairs a stored %s row at open', (status) => {
    const path = tempDbPath();
    createTaskStateRepository(path).close();
    seedStoredTaskRow(path, {
      taskId: 'task-completed',
      role: 'builder',
      chatroomId: 'room-1',
      taskJson: JSON.stringify({
        ...task('task-completed', 'builder', { updatedAt: 500 }),
        status,
      }),
    });

    const repository = createTaskStateRepository(path);
    expect(repository.listAll()).toEqual([]);
    expect(repository.getForRole('room-1', 'builder', 'task-completed')).toBeNull();
    expect(repository.listForRole('room-1', 'builder')).toEqual([]);
    expect(repository.upsert(task('task-completed', 'builder', { updatedAt: 499 }))).toBe(
      'tombstoned'
    );
    expect(repository.upsert(task('task-completed', 'builder', { updatedAt: 500 }))).toBe(
      'tombstoned'
    );
    expect(repository.upsert(task('task-completed', 'builder', { updatedAt: 501 }))).toBe(
      'applied'
    );
    repository.close();
  });

  test('SQLite repair keeps active rows and attempts while it deletes a terminal row', () => {
    const path = tempDbPath();
    const first = createTaskStateRepository(path);
    first.upsert(task('task-active', 'builder', { updatedAt: 100 }));
    first.recordFailedTurn('room-1:builder:task-active');
    first.close();
    seedStoredTaskRow(path, {
      taskId: 'task-completed',
      role: 'builder',
      chatroomId: 'room-1',
      taskJson: JSON.stringify({
        ...task('task-completed', 'builder', { updatedAt: 500 }),
        status: 'completed',
      }),
    });

    const repository = createTaskStateRepository(path);
    expect(repository.listAll().map((row) => row.taskId)).toEqual(['task-active']);
    expect(repository.failureCount('room-1:builder:task-active')).toBe(1);
    expect(repository.upsert(task('task-completed', 'builder', { updatedAt: 500 }))).toBe(
      'tombstoned'
    );
    repository.close();
  });

  test('SQLite repair keeps a newer stored tombstone', () => {
    const path = tempDbPath();
    const first = createTaskStateRepository(path);
    first.remove('room-1', 'builder', 'task-completed', 700);
    first.close();
    seedStoredTaskRow(path, {
      taskId: 'task-completed',
      role: 'builder',
      chatroomId: 'room-1',
      taskJson: JSON.stringify({
        ...task('task-completed', 'builder', { updatedAt: 500 }),
        status: 'completed',
      }),
    });

    const repository = createTaskStateRepository(path);
    expect(repository.upsert(task('task-completed', 'builder', { updatedAt: 700 }))).toBe(
      'tombstoned'
    );
    repository.close();
  });

  test.each(adapters)(
    '%s claims a pending task locally and queues one projection fact',
    (_name, make) => {
      const repository = make();
      repository.upsert(task('task-1', 'builder', { updatedAt: 100 }));

      const outcome = repository.claimTaskLocally({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        occurredAt: 50,
      });

      expect(outcome).toMatchObject({
        kind: 'claimed',
        projection: {
          machineId: 'machine-1',
          taskId: 'task-1',
          status: 'acknowledged',
          occurredAt: 101,
          assignedTo: 'builder',
          acknowledgedAt: 101,
        },
      });
      expect(repository.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
        status: 'acknowledged',
        updatedAt: 101,
      });
      const pending = repository.listPendingProjections();
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({
        taskId: 'task-1',
        status: 'acknowledged',
        occurredAt: 101,
        order: { sequence: 1 },
      });
      expect(pending[0]?.order.journalId).toBeTruthy();
      repository.close();
    }
  );

  test.each(adapters)('%s reports a missing or already claimed task', (_name, make) => {
    const repository = make();
    expect(
      repository.claimTaskLocally({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'missing',
        occurredAt: 100,
      })
    ).toEqual({ kind: 'missing' });

    repository.upsert(task('task-1', 'builder', { status: 'in_progress', updatedAt: 100 }));
    expect(
      repository.claimTaskLocally({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        occurredAt: 200,
      })
    ).toEqual({ kind: 'already-claimed' });
    expect(repository.listPendingProjections()).toEqual([]);
    repository.close();
  });

  test.each(adapters)('%s acknowledges a pending projection by its order', (_name, make) => {
    const repository = make();
    repository.upsert(task('task-1', 'builder', { updatedAt: 100 }));
    repository.upsert(task('task-2', 'builder', { updatedAt: 100 }));
    const first = repository.claimTaskLocally({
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
    if (first.kind !== 'claimed') throw new Error('expected a claimed outcome');

    repository.acknowledgeProjection(first.projection.order);

    const pending = repository.listPendingProjections();
    expect(pending.map((fact) => fact.taskId)).toEqual(['task-2']);
    expect(pending[0]?.order.sequence).toBeGreaterThan(first.projection.order.sequence);
    repository.close();
  });

  test.each(adapters)('%s ignores an acknowledgement that names another journal', (_name, make) => {
    const repository = make();
    repository.upsert(task('task-1', 'builder', { updatedAt: 100 }));
    const outcome = repository.claimTaskLocally({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      occurredAt: 200,
    });
    if (outcome.kind !== 'claimed') throw new Error('expected a claimed outcome');

    repository.acknowledgeProjection({
      journalId: 'another-journal',
      sequence: outcome.projection.order.sequence,
    });

    expect(repository.listPendingProjections()).toHaveLength(1);
    repository.close();
  });

  test.each(adapters)(
    '%s starts a task locally, projects in_progress once, and treats a repeat as a no-op',
    (_name, make) => {
      const repository = make();
      repository.upsert(task('task-1', 'builder', { status: 'acknowledged', updatedAt: 100 }));

      const first = repository.startTaskLocally({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        occurredAt: 200,
      });

      expect(first.kind).toBe('started');
      if (first.kind !== 'started') throw new Error('expected a started outcome');
      expect(repository.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
        status: 'in_progress',
        updatedAt: 200,
      });
      expect(first.projection).toMatchObject({
        machineId: 'machine-1',
        taskId: 'task-1',
        status: 'in_progress',
        occurredAt: 200,
        assignedTo: 'builder',
        startedAt: 200,
      });
      expect(repository.listPendingProjections()).toHaveLength(1);

      const second = repository.startTaskLocally({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        occurredAt: 300,
      });
      expect(second).toEqual({ kind: 'already-started' });
      expect(repository.listPendingProjections()).toHaveLength(1);
      repository.close();
    }
  );

  test.each(adapters)('%s reports a missing local start for an unknown task', (_name, make) => {
    const repository = make();

    expect(
      repository.startTaskLocally({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-missing',
        occurredAt: 200,
      })
    ).toEqual({ kind: 'missing' });
    expect(repository.listPendingProjections()).toEqual([]);
    repository.close();
  });

  test.each(adapters)(
    '%s releases an in-flight task locally and queues one pending projection',
    (_name, make) => {
      for (const status of ['acknowledged', 'in_progress'] as const) {
        const repository = make();
        repository.upsert(
          task('task-1', 'builder', { status, assignedTo: 'Builder', updatedAt: 100 })
        );

        const outcome = repository.releaseTaskLocally({
          chatroomId: 'room-1',
          role: 'builder',
          taskId: 'task-1',
          occurredAt: 50,
        });

        expect(outcome).toMatchObject({
          kind: 'released',
          updatedAt: 101,
          projection: {
            machineId: 'machine-1',
            taskId: 'task-1',
            status: 'pending',
            occurredAt: 101,
            assignedTo: 'Builder',
          },
        });
        expect(repository.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
          status: 'pending',
          assignedTo: 'Builder',
          updatedAt: 101,
        });
        const pending = repository.listPendingProjections();
        expect(pending).toHaveLength(1);
        expect(pending[0]).toMatchObject({
          taskId: 'task-1',
          status: 'pending',
          occurredAt: 101,
          assignedTo: 'Builder',
          order: { sequence: 1 },
        });
        // The pending fact carries no attempt timestamps: Convex clears them.
        expect(pending[0]).not.toHaveProperty('acknowledgedAt');
        expect(pending[0]).not.toHaveProperty('startedAt');
        repository.close();
      }
    }
  );

  test.each(adapters)(
    '%s reports a missing or already pending task on release without a projection',
    (_name, make) => {
      const repository = make();
      expect(
        repository.releaseTaskLocally({
          chatroomId: 'room-1',
          role: 'builder',
          taskId: 'missing',
          occurredAt: 100,
        })
      ).toEqual({ kind: 'missing' });

      repository.upsert(task('task-1', 'builder', { status: 'pending', updatedAt: 100 }));
      expect(
        repository.releaseTaskLocally({
          chatroomId: 'room-1',
          role: 'builder',
          taskId: 'task-1',
          occurredAt: 200,
        })
      ).toEqual({ kind: 'already-pending', updatedAt: 100 });
      // A task in another chatroom or role is outside the release scope.
      expect(
        repository.releaseTaskLocally({
          chatroomId: 'room-2',
          role: 'builder',
          taskId: 'task-1',
          occurredAt: 200,
        })
      ).toEqual({ kind: 'missing' });
      expect(
        repository.releaseTaskLocally({
          chatroomId: 'room-1',
          role: 'planner',
          taskId: 'task-1',
          occurredAt: 200,
        })
      ).toEqual({ kind: 'missing' });
      expect(repository.listPendingProjections()).toEqual([]);
      repository.close();
    }
  );

  test.each(adapters)(
    '%s completes a local task, drops the row, and queues one completed projection',
    (_name, make) => {
      for (const status of ['pending', 'acknowledged', 'in_progress'] as const) {
        const repository = make();
        repository.upsert(
          task('task-1', 'builder', { status, assignedTo: 'Builder', updatedAt: 100 })
        );

        const outcome = repository.completeTaskLocally({
          chatroomId: 'room-1',
          role: 'builder',
          taskId: 'task-1',
          occurredAt: 50,
        });

        expect(outcome).toMatchObject({
          kind: 'completed',
          updatedAt: 101,
          projection: {
            machineId: 'machine-1',
            taskId: 'task-1',
            status: 'completed',
            occurredAt: 101,
            assignedTo: 'Builder',
            completedAt: 101,
          },
        });
        expect(repository.getForRole('room-1', 'builder', 'task-1')).toBeNull();
        // The completion revision is tombstoned, so a replayed active row cannot return.
        expect(
          repository.upsert(task('task-1', 'builder', { status: 'in_progress', updatedAt: 101 }))
        ).toBe('tombstoned');
        const pending = repository.listPendingProjections();
        expect(pending).toHaveLength(1);
        expect(pending[0]).toMatchObject({
          taskId: 'task-1',
          status: 'completed',
          occurredAt: 101,
          completedAt: 101,
          order: { sequence: 1 },
        });

        // A repeated completion finds no active row and queues no second fact.
        expect(
          repository.completeTaskLocally({
            chatroomId: 'room-1',
            role: 'builder',
            taskId: 'task-1',
            occurredAt: 200,
          })
        ).toEqual({ kind: 'missing' });
        expect(repository.listPendingProjections()).toHaveLength(1);
        repository.close();
      }
    }
  );

  test.each(adapters)(
    '%s reports a missing local completion outside the chatroom and role',
    (_name, make) => {
      const repository = make();
      expect(
        repository.completeTaskLocally({
          chatroomId: 'room-1',
          role: 'builder',
          taskId: 'missing',
          occurredAt: 100,
        })
      ).toEqual({ kind: 'missing' });

      repository.upsert(task('task-1', 'builder', { status: 'in_progress', updatedAt: 100 }));
      expect(
        repository.completeTaskLocally({
          chatroomId: 'room-2',
          role: 'builder',
          taskId: 'task-1',
          occurredAt: 200,
        })
      ).toEqual({ kind: 'missing' });
      expect(
        repository.completeTaskLocally({
          chatroomId: 'room-1',
          role: 'planner',
          taskId: 'task-1',
          occurredAt: 200,
        })
      ).toEqual({ kind: 'missing' });
      expect(repository.listPendingProjections()).toEqual([]);
      repository.close();
    }
  );

  test('SQLite keeps the completed projection across a restart', () => {
    const path = tempDbPath();
    const first = createTaskStateRepository(path);
    first.upsert(task('task-1', 'builder', { status: 'in_progress', updatedAt: 100 }));
    const outcome = first.completeTaskLocally({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      occurredAt: 200,
    });
    if (outcome.kind !== 'completed') throw new Error('expected a completed outcome');
    first.close();

    const second = createTaskStateRepository(path);
    expect(second.getForRole('room-1', 'builder', 'task-1')).toBeNull();
    expect(second.listPendingProjections()).toHaveLength(1);
    expect(second.listPendingProjections()[0]).toMatchObject({
      taskId: 'task-1',
      status: 'completed',
      occurredAt: 200,
      completedAt: 200,
      order: outcome.projection.order,
    });
    second.close();
  });

  test('SQLite keeps attempt metadata and the pending projection across a restart', () => {
    const path = tempDbPath();
    const first = createTaskStateRepository(path);
    first.upsert(task('task-1', 'builder', { status: 'in_progress', updatedAt: 100 }));
    first.recordFailedTurn('room-1:builder:task-1');
    first.recordFailedTurn('room-1:builder:task-1');
    const outcome = first.releaseTaskLocally({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      occurredAt: 200,
    });
    if (outcome.kind !== 'released') throw new Error('expected a released outcome');
    first.close();

    const second = createTaskStateRepository(path);
    expect(second.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
      status: 'pending',
      updatedAt: 200,
    });
    expect(second.failureCount('room-1:builder:task-1')).toBe(2);
    expect(second.listPendingProjections()).toHaveLength(1);
    expect(second.listPendingProjections()[0]).toMatchObject({
      taskId: 'task-1',
      status: 'pending',
      occurredAt: 200,
      order: outcome.projection.order,
    });
    second.close();
  });

  test('SQLite keeps the pending projection and its journal across a restart', () => {
    const path = tempDbPath();
    const first = createTaskStateRepository(path);
    first.upsert(task('task-1', 'builder', { updatedAt: 100 }));
    const outcome = first.claimTaskLocally({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      occurredAt: 200,
    });
    if (outcome.kind !== 'claimed') throw new Error('expected a claimed outcome');
    first.close();

    const second = createTaskStateRepository(path);
    const pending = second.listPendingProjections();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      taskId: 'task-1',
      status: 'acknowledged',
      order: outcome.projection.order,
    });
    second.close();
  });

  test('SQLite moves a reassigned task to the new role and keeps its projection across a restart', () => {
    const path = tempDbPath();
    const first = createTaskStateRepository(path);
    first.upsert(task('task-1', 'builder', { status: 'in_progress', updatedAt: 100 }));
    const outcome = first.reassignTaskLocally({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      assignedTo: 'planner',
      occurredAt: 200,
    });
    if (outcome.kind !== 'reassigned') throw new Error('expected a reassigned outcome');
    first.close();

    const second = createTaskStateRepository(path);
    expect(second.getForRole('room-1', 'builder', 'task-1')).toBeNull();
    expect(second.getForRole('room-1', 'planner', 'task-1')).toMatchObject({
      status: 'pending',
      assignedTo: 'planner',
      updatedAt: 200,
      agentConfig: { role: 'planner', machineId: 'machine-1' },
    });
    expect(second.listPendingProjections()).toHaveLength(1);
    expect(second.listPendingProjections()[0]).toMatchObject({
      taskId: 'task-1',
      status: 'pending',
      assignedTo: 'planner',
      occurredAt: 200,
      order: outcome.projection.order,
    });
    second.close();
  });

  test.each(adapters)(
    '%s keeps a pending entry-point task unchanged on reassignment',
    (_name, make) => {
      const repository = make();
      repository.upsert(task('task-1', 'planner'));

      expect(
        repository.reassignTaskLocally({
          chatroomId: 'room-1',
          role: 'planner',
          taskId: 'task-1',
          assignedTo: 'planner',
          occurredAt: 200,
        })
      ).toEqual({ kind: 'unchanged' });
      expect(repository.listPendingProjections()).toEqual([]);
      repository.close();
    }
  );

  test.each(adapters)(
    '%s tombstones the old role key when a team-switch reassignment moves the task',
    (_name, make) => {
      const repository = make();
      repository.upsert(task('task-1', 'builder', { status: 'in_progress', updatedAt: 100 }));

      const outcome = repository.reassignTaskLocally({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        assignedTo: 'planner',
        occurredAt: 200,
      });

      expect(outcome).toMatchObject({ kind: 'reassigned', updatedAt: 200 });
      expect(repository.upsert(task('task-1', 'builder', { updatedAt: 199 }))).toBe('tombstoned');
      expect(repository.upsert(task('task-1', 'builder', { updatedAt: 200 }))).toBe('tombstoned');
      expect(repository.listForRole('room-1', 'builder')).toEqual([]);
      expect(repository.getForRole('room-1', 'planner', 'task-1')).toMatchObject({
        status: 'pending',
        assignedTo: 'planner',
      });
      repository.close();
    }
  );

  test('SQLite rejects a stored projection row that is not valid JSON', () => {
    const path = tempDbPath();
    createTaskStateRepository(path).close();
    const db = new DatabaseSync(path);
    db.prepare('INSERT INTO task_state_projection_outbox (fact_json) VALUES (?)').run('{not json');
    db.close();

    const repository = createTaskStateRepository(path);
    expect(() => repository.listPendingProjections()).toThrow(
      'Invalid task projection outbox fact_json'
    );
    repository.close();
  });

  test('SQLite rejects a stored ladder row that is not valid JSON', () => {
    const path = tempDbPath();
    createTaskStateRepository(path).close();
    const db = new DatabaseSync(path);
    db.prepare(
      'INSERT INTO task_state_attempts (task_key, failures, ladder_json, parked) VALUES (?, ?, ?, ?)'
    ).run('room-1:builder:task-bad', 1, '{not json', 0);
    db.close();

    const repository = createTaskStateRepository(path);
    expect(() => repository.failureCount('room-1:builder:task-bad')).toThrow(
      'Invalid task state ladder_json'
    );
    repository.close();
  });
});
