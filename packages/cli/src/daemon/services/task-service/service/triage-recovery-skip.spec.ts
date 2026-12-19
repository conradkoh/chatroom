/**
 * Triage evidence: what `mode=explicit chatroom=<id> role=<role> released=0
 * skipped=2` counts. `recoverInFlightTasks` scopes the placement-derived
 * machine status feed to the recovered chatroom and role, and any remaining
 * skipped rows are counted with their skip predicate.
 */

import { afterEach, describe, expect, test, vi } from 'vitest';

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
  const query = vi.fn(async () => statuses);
  const service = createTaskService({
    sessionId: 'session-1',
    machineId: 'machine-1',
    convexUrl: 'http://test:3210',
    configurationService: { get: () => undefined } as never,
    handoffRepository: createInMemoryTaskHandoffRepository() as never,
    backend: {
      mutation: mutation as never,
      query: query as never,
    },
    lifecycleOutbox: { enqueue: vi.fn(async () => undefined) },
  });
  return { service, mutation, query };
}

function captureLogs(): string[] {
  const lines: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(' '));
  });
  return lines;
}

function skippedLines(lines: readonly string[]): string[] {
  return lines.filter((line) => line.includes('in-flight recovery skipped'));
}

function summaryLine(lines: readonly string[]): string {
  return lines.find((line) => line.includes('in-flight recovery complete')) ?? '';
}

describe('triage: explicit recovery skip accounting', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('two rows for another chatroom give released=0 skipped=2 with no row for the affected room', async () => {
    const logs = captureLogs();
    const { service, mutation } = serviceWithStatuses([
      statusRow({ taskId: 'other-a', chatroomId: 'room-2' }),
      statusRow({ taskId: 'other-b', chatroomId: 'room-3' }),
    ]);

    await expect(
      service.recoverInFlightTasks({ chatroomId: 'room-1', role: 'coordinator', mode: 'explicit' })
    ).resolves.toEqual({ released: 0, skipped: 2 });
    expect(mutation).not.toHaveBeenCalled();
    expect(skippedLines(logs)).toEqual([
      expect.stringContaining('task=other-a taskChatroom=room-2'),
      expect.stringContaining('task=other-b taskChatroom=room-3'),
    ]);
    for (const line of skippedLines(logs)) {
      expect(line).toContain('predicate=chatroom_mismatch');
    }
    expect(summaryLine(logs)).toContain('statuses=2 released=0 skipped=2');
    service.stopTaskInbox();
  });

  test('a placement-routed in-flight task for the affected room and role is released', async () => {
    const logs = captureLogs();
    const { service, mutation, query } = serviceWithStatuses([
      statusRow({ taskId: 'task-routed', chatroomId: 'room-1' }),
    ]);

    await expect(
      service.recoverInFlightTasks({ chatroomId: 'room-1', role: 'coordinator', mode: 'explicit' })
    ).resolves.toEqual({ released: 1, skipped: 0 });
    expect(query).toHaveBeenCalledWith(api.daemon.taskStatus.listActive, {
      sessionId: 'session-1',
      machineId: 'machine-1',
      chatroomId: 'room-1',
      role: 'coordinator',
    });
    expect(mutation).toHaveBeenCalledWith(
      api.tasks.releaseTaskAfterTurnFailure,
      expect.objectContaining({ chatroomId: 'room-1', role: 'coordinator', taskId: 'task-routed' })
    );
    expect(skippedLines(logs)).toEqual([]);
    expect(summaryLine(logs)).toContain('statuses=1 released=1 skipped=0');
    service.stopTaskInbox();
  });

  test('a pending task in the affected room is also counted as skipped', async () => {
    const logs = captureLogs();
    const { service, mutation } = serviceWithStatuses([
      statusRow({ taskId: 'stuck-pending', chatroomId: 'room-1', status: 'pending' }),
      statusRow({ taskId: 'other-role', chatroomId: 'room-1', assignedTo: 'builder' }),
    ]);

    await expect(
      service.recoverInFlightTasks({ chatroomId: 'room-1', role: 'coordinator', mode: 'explicit' })
    ).resolves.toEqual({ released: 0, skipped: 2 });
    expect(mutation).not.toHaveBeenCalled();
    expect(skippedLines(logs)).toEqual([
      expect.stringContaining('task=stuck-pending taskChatroom=room-1'),
      expect.stringContaining('task=other-role taskChatroom=room-1'),
    ]);
    expect(skippedLines(logs)[0]).toContain('predicate=status=pending');
    expect(skippedLines(logs)[1]).toContain('predicate=assignee_mismatch');
    expect(summaryLine(logs)).toContain('statuses=2 released=0 skipped=2');
    service.stopTaskInbox();
  });

  test('a release refusal counts as skipped and still reports complete', async () => {
    const logs = captureLogs();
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
    expect(skippedLines(logs)).toEqual([
      expect.stringContaining('task=other-room taskChatroom=room-2'),
      expect.stringContaining('task=stale-header taskChatroom=room-1'),
    ]);
    expect(skippedLines(logs)[0]).toContain('predicate=chatroom_mismatch');
    expect(skippedLines(logs)[1]).toContain('predicate=release_refused');
    expect(summaryLine(logs)).toContain('statuses=2 released=0 skipped=2');
    service.stopTaskInbox();
  });
});
