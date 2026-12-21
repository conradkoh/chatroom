import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import {
  createInMemoryTaskHandoffRepository,
  createTaskHandoffRepository,
  type TaskHandoffRepository,
} from './task-handoff-repository.js';

describe('TaskHandoffRepository delete', () => {
  const adapters: [string, () => TaskHandoffRepository][] = [
    [
      'SQLite',
      () =>
        createTaskHandoffRepository(
          join(mkdtempSync(join(tmpdir(), 'task-handoffs-')), 'handoffs.sqlite')
        ),
    ],
    ['in-memory', () => createInMemoryTaskHandoffRepository()],
  ];

  test.each(adapters)('%s deletes one role row and keeps other roles', async (_name, make) => {
    const repository = make();
    await repository.record({
      chatroomId: 'room',
      role: 'Planner',
      taskIds: ['task-1'],
      targetRole: 'builder',
      handedOffAt: 1,
    });
    await repository.record({
      chatroomId: 'room',
      role: 'Builder',
      taskIds: ['task-2'],
      targetRole: 'user',
      handedOffAt: 2,
    });

    await repository.delete('room', 'PLANNER');

    await expect(repository.getLatest('room', 'planner')).resolves.toBeNull();
    await expect(repository.getLatest('room', 'builder')).resolves.toEqual({
      chatroomId: 'room',
      role: 'builder',
      taskIds: ['task-2'],
      targetRole: 'user',
      handedOffAt: 2,
    });
    repository.close();
  });
});

describe('TaskHandoffRepository listForChatroom', () => {
  const adapters: [string, () => TaskHandoffRepository][] = [
    [
      'SQLite',
      () =>
        createTaskHandoffRepository(
          join(mkdtempSync(join(tmpdir(), 'task-handoffs-')), 'handoffs.sqlite')
        ),
    ],
    ['in-memory', () => createInMemoryTaskHandoffRepository()],
  ];

  test.each(adapters)('%s lists only that chatroom rows ordered by role', async (_name, make) => {
    const repository = make();
    await repository.record({
      chatroomId: 'room',
      role: 'Planner',
      taskIds: ['task-1'],
      targetRole: 'builder',
      handedOffAt: 1,
    });
    await repository.record({
      chatroomId: 'room',
      role: 'Builder',
      taskIds: ['task-2'],
      nextTaskId: 'task-3',
      targetRole: 'user',
      handedOffAt: 2,
    });
    await repository.record({
      chatroomId: 'other-room',
      role: 'Planner',
      taskIds: ['task-4'],
      targetRole: 'builder',
      handedOffAt: 3,
    });

    await expect(repository.listForChatroom('room')).resolves.toEqual([
      {
        chatroomId: 'room',
        role: 'builder',
        taskIds: ['task-2'],
        nextTaskId: 'task-3',
        targetRole: 'user',
        handedOffAt: 2,
      },
      {
        chatroomId: 'room',
        role: 'planner',
        taskIds: ['task-1'],
        targetRole: 'builder',
        handedOffAt: 1,
      },
    ]);
    await expect(repository.listForChatroom('empty-room')).resolves.toEqual([]);
    repository.close();
  });
});

describe('TaskHandoffRepository', () => {
  test('upserts and reads the latest handoff per chatroom and role', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'task-handoffs-')), 'handoffs.sqlite');
    const repository = createTaskHandoffRepository(path);
    await repository.record({
      chatroomId: 'room',
      role: 'Planner',
      taskIds: ['task-1'],
      targetRole: 'builder',
      handedOffAt: 1,
    });
    await repository.record({
      chatroomId: 'room',
      role: 'planner',
      taskIds: ['task-2', 'task-3'],
      nextTaskId: 'task-4',
      targetRole: 'builder',
      handedOffAt: 2,
    });

    await expect(repository.getLatest('room', 'PLANNER')).resolves.toEqual({
      chatroomId: 'room',
      role: 'planner',
      taskIds: ['task-2', 'task-3'],
      nextTaskId: 'task-4',
      targetRole: 'builder',
      handedOffAt: 2,
    });
    repository.close();
  });

  test('reads a record from a new repository instance', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'task-handoffs-')), 'handoffs.sqlite');
    const first = createTaskHandoffRepository(path);
    await first.record({
      chatroomId: 'room',
      role: 'builder',
      taskIds: ['task-1'],
      targetRole: 'user',
      handedOffAt: 42,
    });
    first.close();

    const second = createTaskHandoffRepository(path);
    await expect(second.getLatest('room', 'builder')).resolves.toMatchObject({
      taskIds: ['task-1'],
      handedOffAt: 42,
    });
    second.close();
  });

  test('deletes a record from a new repository instance', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'task-handoffs-')), 'handoffs.sqlite');
    const first = createTaskHandoffRepository(path);
    await first.record({
      chatroomId: 'room',
      role: 'builder',
      taskIds: ['task-1'],
      targetRole: 'user',
      handedOffAt: 42,
    });
    await first.delete('room', 'builder');
    first.close();

    const second = createTaskHandoffRepository(path);
    await expect(second.getLatest('room', 'builder')).resolves.toBeNull();
    second.close();
  });
});
