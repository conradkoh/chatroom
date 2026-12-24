import { describe, expect, test, vi } from 'vitest';

import { createStagedTaskDeliveryReader } from './staged-task-delivery-reader.js';
import type { AssignedTaskWithContent } from '../../../../domain/entities/assigned-task.js';
import { createInMemoryTaskDeliverySnapshotStore } from '../repository/in-memory-task-delivery-snapshot-store.js';

function task(overrides: Partial<AssignedTaskWithContent> = {}): AssignedTaskWithContent {
  return {
    taskId: 'task-1',
    chatroomId: 'room-1',
    status: 'pending',
    assignedTo: 'builder',
    updatedAt: 100,
    createdAt: 100,
    agentConfig: { role: 'builder', machineId: 'machine-1' },
    taskContent: 'BODY',
    ...overrides,
  };
}

function readerWith(row: AssignedTaskWithContent | null) {
  const gateway = {
    loadAssignedTaskForAction: vi.fn(async () => row),
    loadDeliveryPrompt: vi.fn(async () => ({ fullCliOutput: 'PROMPT' })),
  };
  return createStagedTaskDeliveryReader({
    gateway,
    snapshots: createInMemoryTaskDeliverySnapshotStore(),
    sessionId: 'session-1',
    machineId: 'machine-1',
  });
}

const lookup = {
  chatroomId: 'room-1',
  role: 'builder',
  taskId: 'task-1',
  expectedRevision: { status: 'acknowledged', updatedAt: 200 },
};

describe('createStagedTaskDeliveryReader revision check', () => {
  test('accepts a backend row older than the local revision after a local claim', async () => {
    const reader = readerWith(task({ status: 'pending', updatedAt: 100 }));

    await expect(reader.loadAssignedTaskForAction(lookup)).resolves.toMatchObject({
      kind: 'found',
      task: { taskId: 'task-1' },
    });
  });

  test('accepts a backend row at the exact local revision', async () => {
    const reader = readerWith(task({ status: 'acknowledged', updatedAt: 200 }));

    await expect(reader.loadAssignedTaskForAction(lookup)).resolves.toMatchObject({
      kind: 'found',
      task: { status: 'acknowledged' },
    });
  });

  test('reports a backend row newer than the notification revision as stale', async () => {
    const reader = readerWith(task({ status: 'in_progress', updatedAt: 300 }));

    await expect(reader.loadAssignedTaskForAction(lookup)).resolves.toEqual({
      kind: 'stale_revision',
    });
  });

  test('reports a backend row at the same revision with a different status as stale', async () => {
    const reader = readerWith(task({ status: 'in_progress', updatedAt: 200 }));

    await expect(reader.loadAssignedTaskForAction(lookup)).resolves.toEqual({
      kind: 'stale_revision',
    });
  });

  test('reports a missing task when the backend has no row', async () => {
    const reader = readerWith(null);

    await expect(reader.loadAssignedTaskForAction(lookup)).resolves.toEqual({ kind: 'missing' });
  });

  test('reports a missing task when the row belongs to another chatroom', async () => {
    const reader = readerWith(task({ chatroomId: 'room-2' }));

    await expect(reader.loadAssignedTaskForAction(lookup)).resolves.toEqual({ kind: 'missing' });
  });
});
