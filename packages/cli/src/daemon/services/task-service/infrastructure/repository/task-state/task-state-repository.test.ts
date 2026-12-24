import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { describe, expect, test } from 'vitest';

import { createTaskStateRepository } from './task-state-repository.js';
import type { AssignedTask } from '../../../../../domain/entities/assigned-task.js';
import {
  buildTaskProjectionFact,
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

/** Creates a version 1 store with the pre-v2 table shape and seed rows. */
function seedV1Store(
  path: string,
  rows: readonly {
    taskId: string;
    role: string;
    chatroomId: string;
    task: Record<string, unknown>;
  }[]
): void {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE task_state_tasks (
      task_id TEXT NOT NULL,
      role TEXT NOT NULL,
      chatroom_id TEXT NOT NULL,
      task_json TEXT NOT NULL,
      PRIMARY KEY (task_id, role)
    );
    CREATE INDEX task_state_tasks_by_chatroom_role ON task_state_tasks (chatroom_id, role);
    CREATE TABLE task_state_tombstones (
      task_key TEXT PRIMARY KEY,
      terminal_updated_at INTEGER NOT NULL
    );
    CREATE TABLE task_state_attempts (
      task_key TEXT PRIMARY KEY,
      failures INTEGER NOT NULL,
      ladder_json TEXT,
      parked INTEGER NOT NULL
    );
    CREATE TABLE task_state_markers (
      chatroom_id TEXT NOT NULL,
      role_key TEXT NOT NULL,
      role TEXT NOT NULL,
      task_id TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      PRIMARY KEY (chatroom_id, role_key)
    );
    CREATE TABLE task_state_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE task_state_projection_outbox (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      fact_json TEXT NOT NULL
    );
    INSERT INTO task_state_meta (key, value) VALUES ('initialized', '1');
  `);
  const insert = db.prepare(
    'INSERT INTO task_state_tasks (task_id, role, chatroom_id, task_json) VALUES (?, ?, ?, ?)'
  );
  for (const row of rows) {
    insert.run(row.taskId, row.role, row.chatroomId, JSON.stringify(row.task));
  }
  db.prepare('INSERT INTO task_state_tombstones (task_key, terminal_updated_at) VALUES (?, ?)').run(
    'task-retired:builder',
    900
  );
  db.close();
}

/** Creates a version 2 store with a task table and pending ordered projection rows. */
function seedV2Store(
  path: string,
  rows: readonly {
    taskId: string;
    role: string;
    chatroomId: string;
    task: AssignedTask;
  }[],
  pendingFacts: readonly Record<string, unknown>[],
  journalId: string
): void {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE task_state_tasks (
      task_id TEXT PRIMARY KEY,
      chatroom_id TEXT NOT NULL,
      role TEXT NOT NULL,
      task_json TEXT NOT NULL
    );
    CREATE INDEX task_state_tasks_by_chatroom_role ON task_state_tasks (chatroom_id, role);
    CREATE TABLE task_state_attempts (
      task_key TEXT PRIMARY KEY,
      failures INTEGER NOT NULL,
      ladder_json TEXT,
      parked INTEGER NOT NULL
    );
    CREATE TABLE task_state_markers (
      chatroom_id TEXT NOT NULL,
      role_key TEXT NOT NULL,
      role TEXT NOT NULL,
      task_id TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      PRIMARY KEY (chatroom_id, role_key)
    );
    CREATE TABLE task_state_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE task_state_projection_outbox (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      fact_json TEXT NOT NULL
    );
    INSERT INTO task_state_meta (key, value) VALUES ('initialized', '1');
    INSERT INTO task_state_meta (key, value) VALUES ('schema_version', '2');
  `);
  const insertTaskRow = db.prepare(
    'INSERT INTO task_state_tasks (task_id, role, chatroom_id, task_json) VALUES (?, ?, ?, ?)'
  );
  for (const row of rows) {
    insertTaskRow.run(row.taskId, row.role, row.chatroomId, JSON.stringify(row.task));
  }
  db.prepare("INSERT INTO task_state_meta (key, value) VALUES ('projection_journal_id', ?)").run(
    journalId
  );
  const insertProjection = db.prepare(
    'INSERT INTO task_state_projection_outbox (fact_json) VALUES (?)'
  );
  for (const fact of pendingFacts) {
    insertProjection.run(JSON.stringify(fact));
  }
  db.close();
}

describe('buildTaskProjectionFact', () => {
  test('maps the row fields and carries only present timestamps', () => {
    const row = task('task-1', 'builder', {
      status: 'completed',
      updatedAt: 400,
      acknowledgedAt: 200,
      startedAt: 300,
      completedAt: 400,
    });

    expect(buildTaskProjectionFact(row)).toEqual({
      machineId: 'machine-1',
      taskId: 'task-1',
      status: 'completed',
      updatedAt: 400,
      assignedTo: 'builder',
      acknowledgedAt: 200,
      startedAt: 300,
      completedAt: 400,
    });
    expect(buildTaskProjectionFact(task('task-2', 'builder', { updatedAt: 100 }))).toEqual({
      machineId: 'machine-1',
      taskId: 'task-2',
      status: 'pending',
      updatedAt: 100,
      assignedTo: 'builder',
    });
  });
});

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

  test.each(adapters)('%s keeps a completed row and guards it by revision', (_name, make) => {
    const repository = make();
    repository.upsert(task('task-1', 'builder', { status: 'in_progress', updatedAt: 100 }));

    const outcome = repository.completeTaskLocally({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      occurredAt: 200,
    });

    expect(outcome).toMatchObject({ kind: 'completed', updatedAt: 200 });
    expect(repository.listForRole('room-1', 'builder')).toEqual([]);
    expect(repository.listAll()).toEqual([]);
    expect(repository.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
      status: 'completed',
      updatedAt: 200,
    });
    // An active row at or below the completion revision cannot return.
    expect(
      repository.upsert(task('task-1', 'builder', { status: 'pending', updatedAt: 199 }))
    ).toBe('stale');
    expect(
      repository.upsert(task('task-1', 'builder', { status: 'pending', updatedAt: 200 }))
    ).toBe('stale');
    expect(repository.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
      status: 'completed',
      updatedAt: 200,
    });
    // A strictly newer active row is adopted.
    expect(
      repository.upsert(task('task-1', 'builder', { status: 'pending', updatedAt: 201 }))
    ).toBe('applied');
    expect(repository.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
      status: 'pending',
      updatedAt: 201,
    });
    repository.close();
  });

  test.each(adapters)(
    '%s rejects an active row for another role at a completed revision',
    (_name, make) => {
      const repository = make();
      repository.upsert(task('task-1', 'builder', { status: 'in_progress', updatedAt: 100 }));
      repository.completeTaskLocally({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        occurredAt: 200,
      });

      // A feed row for another role at an equal revision is stale too.
      expect(repository.upsert(task('task-1', 'planner', { updatedAt: 200 }))).toBe('stale');
      expect(repository.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
        status: 'completed',
      });
      expect(repository.listAll()).toEqual([]);
      repository.close();
    }
  );

  test.each(adapters)('%s reports terminal and already-completed outcomes', (_name, make) => {
    const repository = make();
    repository.upsert(task('task-1', 'builder', { status: 'in_progress', updatedAt: 100 }));
    const completed = repository.completeTaskLocally({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      occurredAt: 200,
    });
    if (completed.kind !== 'completed') throw new Error('expected a completed outcome');

    const claim = repository.claimTaskLocally({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      occurredAt: 300,
    });
    const start = repository.startTaskLocally({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      occurredAt: 300,
    });
    const release = repository.releaseTaskLocally({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      occurredAt: 300,
    });
    const reassign = repository.reassignTaskLocally({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      assignedTo: 'planner',
      occurredAt: 300,
    });
    const completeAgain = repository.completeTaskLocally({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      occurredAt: 300,
    });

    expect(claim).toEqual({ kind: 'terminal', updatedAt: 200 });
    expect(start).toEqual({ kind: 'terminal', updatedAt: 200 });
    expect(release).toEqual({ kind: 'terminal', updatedAt: 200 });
    expect(reassign).toEqual({ kind: 'terminal', updatedAt: 200 });
    expect(completeAgain).toEqual({ kind: 'already-completed', updatedAt: 200 });
    expect(repository.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
      status: 'completed',
      updatedAt: 200,
      agentConfig: { role: 'builder' },
    });
    expect(repository.listPendingSync()).toHaveLength(1);
    repository.close();
  });

  test.each(adapters)('%s prunes only synced completed rows', (_name, make) => {
    const repository = make();
    repository.upsert(task('task-1', 'builder', { status: 'in_progress', updatedAt: 100 }));
    repository.upsert(task('task-2', 'builder', { status: 'in_progress', updatedAt: 100 }));
    const first = repository.completeTaskLocally({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      occurredAt: 200,
    });
    const second = repository.completeTaskLocally({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-2',
      occurredAt: 200,
    });
    if (first.kind !== 'completed' || second.kind !== 'completed') {
      throw new Error('expected completed outcomes');
    }

    // Both completed rows stay while their projections are pending.
    expect(repository.pruneSyncedCompleted()).toBe(0);
    repository.acknowledgeSync('task-1', 200);
    expect(repository.pruneSyncedCompleted()).toBe(1);
    expect(repository.getForRole('room-1', 'builder', 'task-1')).toBeNull();
    expect(repository.getForRole('room-1', 'builder', 'task-2')).toMatchObject({
      status: 'completed',
    });
    expect(repository.listAll()).toEqual([]);

    repository.acknowledgeSync('task-2', 200);
    expect(repository.pruneSyncedCompleted()).toBe(1);
    expect(repository.getForRole('room-1', 'builder', 'task-2')).toBeNull();
    expect(repository.pruneSyncedCompleted()).toBe(0);
    repository.close();
  });

  test.each(adapters)('%s clearStreamState keeps rows with a pending sync', (_name, make) => {
    const repository = make();
    repository.upsert(task('task-1', 'builder', { status: 'in_progress', updatedAt: 100 }));
    repository.upsert(task('task-2', 'builder', { status: 'in_progress', updatedAt: 100 }));
    repository.upsert(task('task-3', 'builder', { status: 'in_progress', updatedAt: 100 }));
    repository.completeTaskLocally({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-2',
      occurredAt: 200,
    });
    const synced = repository.completeTaskLocally({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-3',
      occurredAt: 200,
    });
    if (synced.kind !== 'completed') throw new Error('expected a completed outcome');
    repository.acknowledgeSync('task-3', 200);

    repository.clearStreamState();

    expect(repository.getForRole('room-1', 'builder', 'task-1')).toBeNull();
    expect(repository.getForRole('room-1', 'builder', 'task-2')).toMatchObject({
      status: 'completed',
    });
    expect(repository.getForRole('room-1', 'builder', 'task-3')).toBeNull();
    expect(repository.listAll()).toEqual([]);
    expect(repository.listPendingSync().map((fact) => fact.taskId)).toEqual(['task-2']);
    repository.close();
  });

  test.each(adapters)(
    '%s keeps one dirty row per task and acks only its current revision',
    (_name, make) => {
      const repository = make();
      repository.upsert(task('task-1', 'builder', { updatedAt: 100 }));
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

      const pending = repository.listPendingSync();
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({
        taskId: 'task-1',
        status: 'in_progress',
        updatedAt: 300,
        startedAt: 300,
      });

      // An acknowledgement for the older revision leaves the newer dirty row.
      repository.acknowledgeSync('task-1', 200);
      expect(repository.listPendingSync()).toHaveLength(1);

      repository.acknowledgeSync('task-1', 300);
      expect(repository.listPendingSync()).toEqual([]);
      repository.close();
    }
  );

  test.each(adapters)('%s drops a dirty row whose task row is missing', (_name, make) => {
    const repository = make();
    repository.upsert(task('task-1', 'builder', { updatedAt: 100 }));
    repository.claimTaskLocally({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      occurredAt: 200,
    });

    repository.replace([]);

    expect(repository.listPendingSync()).toEqual([]);
    repository.close();
  });

  test.each(adapters)(
    '%s drops a dirty row when a newer revision replaces the local row',
    (_name, make) => {
      const repository = make();
      repository.upsert(task('task-1', 'builder', { updatedAt: 100 }));
      repository.claimTaskLocally({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        occurredAt: 200,
      });

      // A snapshot adopts a strictly newer backend revision for the task.
      repository.reconcileStatuses([
        task('task-1', 'builder', { status: 'in_progress', updatedAt: 300 }),
      ]);

      expect(repository.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
        status: 'in_progress',
        updatedAt: 300,
      });
      // The dirty revision 200 no longer names the local row, so no fact is sent.
      expect(repository.listPendingSync()).toEqual([]);
      repository.close();
    }
  );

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
      task('done', 'builder', { status: 'completed', updatedAt: 10 }),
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
    expect(repository.getForRole('room-1', 'builder', 'done')).toMatchObject({
      status: 'completed',
      updatedAt: 10,
    });
    expect(repository.getForRole('room-1', 'planner', 'planner-task')).toBeNull();
    // A removed active row leaves no tombstone; a later feed row can rebuild it.
    expect(repository.upsert(task('stale', 'builder', { updatedAt: 1 }))).toBe('applied');

    repository.upsert(task('planner-task', 'planner', { updatedAt: 5 }));
    repository.replaceRole('room-1', 'builder', [task('rehydrated', 'builder', { updatedAt: 4 })]);
    expect(repository.listForRole('room-1', 'builder').map((row) => row.taskId)).toEqual([
      'rehydrated',
    ]);
    expect(repository.getForRole('room-1', 'builder', 'kept')).toBeNull();
    // A completed row stays through the active feed replace until pruned.
    expect(repository.getForRole('room-1', 'builder', 'done')).toMatchObject({
      status: 'completed',
      updatedAt: 10,
    });

    repository.clearRole('room-1', 'BUILDER');
    expect(repository.listForRole('room-1', 'builder')).toEqual([]);
    expect(repository.getForRole('room-1', 'builder', 'done')).toBeNull();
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

  test('SQLite restores tasks and attempts after a restart', () => {
    const path = tempDbPath();
    const first = createTaskStateRepository(path);
    first.replace([task('task-kept', 'builder', { updatedAt: 200 })]);
    first.remove('room-1', 'builder', 'task-removed');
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
    // A removed row leaves no tombstone; a later authoritative row can rebuild it.
    expect(second.upsert(task('task-removed', 'builder', { updatedAt: 500 }))).toBe('applied');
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

  test('SQLite migrates a version 1 store through version 2 to version 3', () => {
    const path = tempDbPath();
    seedV1Store(path, [
      {
        taskId: 'task-active',
        role: 'builder',
        chatroomId: 'room-1',
        task: task('task-active', 'builder', { updatedAt: 100 }),
      },
      {
        taskId: 'task-done',
        role: 'builder',
        chatroomId: 'room-1',
        task: { ...task('task-done', 'builder', { updatedAt: 200 }), status: 'completed' },
      },
      {
        taskId: 'task-closed',
        role: 'builder',
        chatroomId: 'room-1',
        task: { ...task('task-closed', 'builder', { updatedAt: 300 }), status: 'closed' },
      },
      {
        taskId: 'task-moved',
        role: 'builder',
        chatroomId: 'room-1',
        task: task('task-moved', 'builder', { updatedAt: 50 }),
      },
      {
        taskId: 'task-moved',
        role: 'planner',
        chatroomId: 'room-1',
        task: task('task-moved', 'planner', { updatedAt: 400 }),
      },
    ]);

    const repository = createTaskStateRepository(path);

    expect(repository.isInitialized()).toBe(true);
    expect(
      repository
        .listAll()
        .map((row) => row.taskId)
        .sort()
    ).toEqual(['task-active', 'task-moved']);
    expect(repository.getForRole('room-1', 'planner', 'task-moved')).toMatchObject({
      taskId: 'task-moved',
      updatedAt: 400,
      agentConfig: { role: 'planner' },
    });
    expect(repository.getForRole('room-1', 'builder', 'task-moved')).toBeNull();
    expect(repository.getForRole('room-1', 'builder', 'task-closed')).toBeNull();
    expect(repository.getForRole('room-1', 'builder', 'task-done')).toMatchObject({
      status: 'completed',
      updatedAt: 200,
    });
    expect(repository.upsert(task('task-done', 'builder', { updatedAt: 200 }))).toBe('stale');
    expect(repository.upsert(task('task-done', 'builder', { updatedAt: 201 }))).toBe('applied');
    repository.close();

    const db = new DatabaseSync(path);
    const tables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
        name: string;
      }[]
    ).map((row) => row.name);
    expect(tables).not.toContain('task_state_tombstones');
    expect(tables).not.toContain('task_state_projection_outbox');
    expect(tables).toContain('task_state_sync_outbox');
    const columns = db.prepare('PRAGMA table_info(task_state_tasks)').all() as {
      name: string;
      pk: number;
    }[];
    expect(columns.filter((column) => column.pk > 0).map((column) => column.name)).toEqual([
      'task_id',
    ]);
    const version = db
      .prepare("SELECT value FROM task_state_meta WHERE key = 'schema_version'")
      .get() as { value: string };
    expect(version.value).toBe('3');
    db.close();
  });

  test('SQLite migrates a version 2 store and converts pending outbox rows to dirty sync rows', () => {
    const path = tempDbPath();
    seedV2Store(
      path,
      [
        {
          taskId: 'task-1',
          role: 'builder',
          chatroomId: 'room-1',
          task: task('task-1', 'builder', { updatedAt: 200 }),
        },
        {
          taskId: 'task-2',
          role: 'builder',
          chatroomId: 'room-1',
          task: task('task-2', 'builder', { updatedAt: 300 }),
        },
      ],
      [
        { taskId: 'task-1', occurredAt: 9_000 },
        { taskId: 'task-2', occurredAt: 9_100 },
        { taskId: 'task-missing', occurredAt: 9_200 },
        { noTaskId: true },
      ],
      'journal-v2'
    );

    const repository = createTaskStateRepository(path);
    const pending = repository.listPendingSync();
    expect(pending.map((fact) => [fact.taskId, fact.updatedAt])).toEqual([
      ['task-1', 200],
      ['task-2', 300],
    ]);
    repository.close();

    const db = new DatabaseSync(path);
    const tables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
        name: string;
      }[]
    ).map((row) => row.name);
    expect(tables).toContain('task_state_sync_outbox');
    expect(tables).not.toContain('task_state_projection_outbox');
    expect(tables).not.toContain('task_state_tombstones');
    const columns = db.prepare('PRAGMA table_info(task_state_sync_outbox)').all() as {
      name: string;
      pk: number;
    }[];
    expect(columns.filter((column) => column.pk > 0).map((column) => column.name)).toEqual([
      'task_id',
    ]);
    const journal = db
      .prepare("SELECT value FROM task_state_meta WHERE key = 'projection_journal_id'")
      .get() as { value: string } | undefined;
    expect(journal).toBeUndefined();
    const version = db
      .prepare("SELECT value FROM task_state_meta WHERE key = 'schema_version'")
      .get() as { value: string };
    expect(version.value).toBe('3');
    db.close();
  });

  test('SQLite drops version 1 rows with unreadable task_json or a non-integer schema_version', () => {
    const path = tempDbPath();
    seedV1Store(path, [
      {
        taskId: 'task-valid',
        role: 'builder',
        chatroomId: 'room-1',
        task: { ...task('task-valid', 'builder', { updatedAt: 100 }) },
      },
    ]);
    const db = new DatabaseSync(path);
    db.prepare("INSERT INTO task_state_meta (key, value) VALUES ('schema_version', '3.0')").run();
    const insertTask = db.prepare(
      'INSERT INTO task_state_tasks (task_id, role, chatroom_id, task_json) VALUES (?, ?, ?, ?)'
    );
    insertTask.run('task-bad-json', 'builder', 'room-1', '{not json');
    insertTask.run(
      'task-no-fields',
      'builder',
      'room-1',
      JSON.stringify({ taskId: 'task-no-fields' })
    );
    db.close();

    const repository = createTaskStateRepository(path);
    expect(repository.listAll().map((row) => row.taskId)).toEqual(['task-valid']);
    repository.close();

    const check = new DatabaseSync(path);
    const version = check
      .prepare("SELECT value FROM task_state_meta WHERE key = 'schema_version'")
      .get() as { value: string };
    expect(version.value).toBe('3');
    check.close();
  });

  test('SQLite version 2 migration skips outbox facts without a usable task revision', () => {
    const path = tempDbPath();
    seedV2Store(
      path,
      [
        {
          taskId: 'task-1',
          role: 'builder',
          chatroomId: 'room-1',
          task: task('task-1', 'builder', { updatedAt: 200 }),
        },
      ],
      [
        { taskId: 'task-1', occurredAt: 9_000 },
        { taskId: '', occurredAt: 9_100 },
        { taskId: 42, occurredAt: 9_200 },
      ],
      'journal-v2'
    );
    const db = new DatabaseSync(path);
    db.prepare('INSERT INTO task_state_projection_outbox (fact_json) VALUES (?)').run('{not json');
    db.prepare(
      'INSERT INTO task_state_tasks (task_id, role, chatroom_id, task_json) VALUES (?, ?, ?, ?)'
    ).run(
      'task-closed',
      'builder',
      'room-1',
      JSON.stringify({ ...task('task-closed', 'builder', { updatedAt: 600 }), status: 'closed' })
    );
    db.prepare('INSERT INTO task_state_projection_outbox (fact_json) VALUES (?)').run(
      JSON.stringify({ taskId: 'task-closed' })
    );
    db.close();

    const repository = createTaskStateRepository(path);
    expect(repository.listPendingSync().map((fact) => [fact.taskId, fact.updatedAt])).toEqual([
      ['task-1', 200],
    ]);
    repository.close();
  });

  test('SQLite reopens a version 3 store without migrating', () => {
    const path = tempDbPath();
    const first = createTaskStateRepository(path);
    first.replace([
      task('task-active', 'builder', { updatedAt: 100 }),
      task('task-done', 'builder', { status: 'completed', updatedAt: 200 }),
    ]);
    first.close();

    const second = createTaskStateRepository(path);
    expect(second.listAll().map((row) => row.taskId)).toEqual(['task-active']);
    expect(second.getForRole('room-1', 'builder', 'task-done')).toMatchObject({
      status: 'completed',
      updatedAt: 200,
    });
    second.close();
    const db = new DatabaseSync(path);
    const version = db
      .prepare("SELECT value FROM task_state_meta WHERE key = 'schema_version'")
      .get() as { value: string };
    expect(version.value).toBe('3');
    db.close();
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
          updatedAt: 101,
          assignedTo: 'builder',
          acknowledgedAt: 101,
        },
      });
      expect(repository.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
        status: 'acknowledged',
        updatedAt: 101,
      });
      const pending = repository.listPendingSync();
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({
        taskId: 'task-1',
        status: 'acknowledged',
        updatedAt: 101,
      });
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
    expect(repository.listPendingSync()).toEqual([]);
    repository.close();
  });

  test.each(adapters)('%s acknowledges a pending sync by its task and revision', (_name, make) => {
    const repository = make();
    repository.upsert(task('task-1', 'builder', { updatedAt: 100 }));
    repository.upsert(task('task-2', 'builder', { updatedAt: 100 }));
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

    repository.acknowledgeSync('task-1', 200);

    const pending = repository.listPendingSync();
    expect(pending.map((fact) => fact.taskId)).toEqual(['task-2']);
    repository.close();
  });

  test.each(adapters)('%s ignores an acknowledgement for another revision', (_name, make) => {
    const repository = make();
    repository.upsert(task('task-1', 'builder', { updatedAt: 100 }));
    repository.claimTaskLocally({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      occurredAt: 200,
    });

    repository.acknowledgeSync('task-1', 199);

    expect(repository.listPendingSync()).toHaveLength(1);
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
        updatedAt: 200,
        assignedTo: 'builder',
        startedAt: 200,
      });
      expect(repository.listPendingSync()).toHaveLength(1);

      const second = repository.startTaskLocally({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        occurredAt: 300,
      });
      expect(second).toEqual({ kind: 'already-started' });
      expect(repository.listPendingSync()).toHaveLength(1);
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
    expect(repository.listPendingSync()).toEqual([]);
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
            updatedAt: 101,
            assignedTo: 'Builder',
          },
        });
        expect(repository.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
          status: 'pending',
          assignedTo: 'Builder',
          updatedAt: 101,
        });
        const pending = repository.listPendingSync();
        expect(pending).toHaveLength(1);
        expect(pending[0]).toMatchObject({
          taskId: 'task-1',
          status: 'pending',
          updatedAt: 101,
          assignedTo: 'Builder',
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
      expect(repository.listPendingSync()).toEqual([]);
      repository.close();
    }
  );

  test.each(adapters)(
    '%s completes a local task, keeps the completed row, and queues one projection',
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
            updatedAt: 101,
            assignedTo: 'Builder',
            completedAt: 101,
          },
        });
        expect(repository.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
          status: 'completed',
          assignedTo: 'Builder',
          updatedAt: 101,
        });
        expect(repository.listForRole('room-1', 'builder')).toEqual([]);
        expect(repository.listAll()).toEqual([]);
        // The completed row blocks a replayed active row at the same revision.
        expect(
          repository.upsert(task('task-1', 'builder', { status: 'in_progress', updatedAt: 101 }))
        ).toBe('stale');
        const pending = repository.listPendingSync();
        expect(pending).toHaveLength(1);
        expect(pending[0]).toMatchObject({
          taskId: 'task-1',
          status: 'completed',
          updatedAt: 101,
          completedAt: 101,
        });

        // A repeated completion returns already-completed and queues no second fact.
        expect(
          repository.completeTaskLocally({
            chatroomId: 'room-1',
            role: 'builder',
            taskId: 'task-1',
            occurredAt: 200,
          })
        ).toEqual({ kind: 'already-completed', updatedAt: 101 });
        expect(repository.listPendingSync()).toHaveLength(1);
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
      expect(repository.listPendingSync()).toEqual([]);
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
    expect(second.getForRole('room-1', 'builder', 'task-1')).toMatchObject({
      status: 'completed',
      updatedAt: 200,
    });
    expect(second.listForRole('room-1', 'builder')).toEqual([]);
    expect(second.listPendingSync()).toHaveLength(1);
    expect(second.listPendingSync()[0]).toMatchObject({
      taskId: 'task-1',
      status: 'completed',
      updatedAt: 200,
      completedAt: 200,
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
    expect(second.listPendingSync()).toHaveLength(1);
    expect(second.listPendingSync()[0]).toMatchObject({
      taskId: 'task-1',
      status: 'pending',
      updatedAt: 200,
    });
    second.close();
  });

  test('SQLite keeps the dirty sync row across a restart', () => {
    const path = tempDbPath();
    const first = createTaskStateRepository(path);
    first.upsert(task('task-1', 'builder', { updatedAt: 100 }));
    first.claimTaskLocally({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
      occurredAt: 200,
    });
    first.close();

    const second = createTaskStateRepository(path);
    const pending = second.listPendingSync();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      taskId: 'task-1',
      status: 'acknowledged',
      updatedAt: 200,
      acknowledgedAt: 200,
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
    expect(second.listPendingSync()).toHaveLength(1);
    expect(second.listPendingSync()[0]).toMatchObject({
      taskId: 'task-1',
      status: 'pending',
      assignedTo: 'planner',
      updatedAt: 200,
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
      expect(repository.listPendingSync()).toEqual([]);
      repository.close();
    }
  );

  test.each(adapters)(
    '%s updates a reassigned row in place and rejects a stale old-role feed row',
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
      expect(repository.listForRole('room-1', 'builder')).toEqual([]);
      expect(repository.getForRole('room-1', 'builder', 'task-1')).toBeNull();
      expect(repository.getForRole('room-1', 'planner', 'task-1')).toMatchObject({
        status: 'pending',
        assignedTo: 'planner',
        updatedAt: 200,
        agentConfig: { role: 'planner' },
      });
      // A stale feed row for the old role does not resurrect a second row.
      expect(repository.upsert(task('task-1', 'builder', { updatedAt: 199 }))).toBe('stale');
      expect(repository.listForRole('room-1', 'builder')).toEqual([]);
      expect(repository.listAll()).toHaveLength(1);
      expect(repository.getForRole('room-1', 'planner', 'task-1')).toMatchObject({
        status: 'pending',
        agentConfig: { role: 'planner' },
      });
      expect(repository.listPendingSync()).toHaveLength(1);
      repository.close();
    }
  );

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
