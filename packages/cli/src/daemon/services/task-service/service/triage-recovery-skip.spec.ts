/**
 * Triage evidence: what `mode=explicit chatroom=<id> role=<role> released=0
 * skipped=2` counts. `recoverInFlightTasks` reads the machine-wide status feed,
 * so two skipped rows can belong to other chatrooms or roles, or to the
 * affected pending task itself.
 */

import { describe, expect, test, vi } from 'vitest';

import { createTaskService } from './task-service.js';
import { api } from '../../../../api.js';
import { createInMemoryTaskHandoffRepository } from '../infrastructure/repository/task-handoff-repository.js';

function statusRow(overrides: Record<string, unknown> = {}) {
  return {
    taskId: 'task-1',
    chatroomId: 'room-1',
    status: 'in_progress' as const,
    assignedTo: 'coordinator',
    updatedAt: 2_000,
    createdAt: 1_000,
    agentConfig: { role: 'coordinator', machineId: 'machine-1' },
    ...overrides,
  };
}

function serviceWithStatuses(
  statuses: readonly ReturnType<typeof statusRow>[],
  mutation = vi.fn(async () => ({ released: true, status: 'pending', updatedAt: 3_000 }))
) {
  const service = createTaskService({
    sessionId: 'session-1',
    machineId: 'machine-1',
    convexUrl: 'http://test:3210',
    configurationService: { get: () => undefined } as never,
    handoffRepository: createInMemoryTaskHandoffRepository() as never,
    backend: {
      mutation: mutation as never,
      query: vi.fn(async () => statuses) as never,
    },
    lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
  });
  return { service, mutation };
}

describe('triage: explicit recovery skip accounting', () => {
  test('two rows for another chatroom give released=0 skipped=2 with no row for the affected room', async () => {
    const { service, mutation } = serviceWithStatuses([
      statusRow({ taskId: 'other-a', chatroomId: 'room-2' }),
      statusRow({ taskId: 'other-b', chatroomId: 'room-3' }),
    ]);

    await expect(
      service.recoverInFlightTasks({ chatroomId: 'room-1', role: 'coordinator', mode: 'explicit' })
    ).resolves.toEqual({ released: 0, skipped: 2 });
    expect(mutation).not.toHaveBeenCalled();
    service.stopTaskInbox();
  });

  test('a pending task in the affected room is also counted as skipped', async () => {
    const { service, mutation } = serviceWithStatuses([
      statusRow({ taskId: 'stuck-pending', chatroomId: 'room-1', status: 'pending' }),
      statusRow({ taskId: 'other-role', chatroomId: 'room-1', assignedTo: 'builder' }),
    ]);

    await expect(
      service.recoverInFlightTasks({ chatroomId: 'room-1', role: 'coordinator', mode: 'explicit' })
    ).resolves.toEqual({ released: 0, skipped: 2 });
    expect(mutation).not.toHaveBeenCalled();
    service.stopTaskInbox();
  });

  test('a release refusal counts as skipped and still reports complete', async () => {
    const mutation = vi.fn(async () => ({
      released: false,
      status: 'pending',
      updatedAt: 3_000,
    }));
    const { service } = serviceWithStatuses(
      [
        statusRow({ taskId: 'stale-header', chatroomId: 'room-1' }),
        statusRow({ taskId: 'other-room', chatroomId: 'room-2' }),
      ],
      mutation
    );

    await expect(
      service.recoverInFlightTasks({ chatroomId: 'room-1', role: 'coordinator', mode: 'explicit' })
    ).resolves.toEqual({ released: 0, skipped: 2 });
    expect(mutation).toHaveBeenCalledTimes(1);
    expect(mutation).toHaveBeenCalledWith(
      api.tasks.releaseTaskAfterTurnFailure,
      expect.objectContaining({ taskId: 'stale-header' })
    );
    service.stopTaskInbox();
  });
});
