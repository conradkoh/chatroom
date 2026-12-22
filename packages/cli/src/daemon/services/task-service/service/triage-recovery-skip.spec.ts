/**
 * Triage evidence: what `mode=explicit chatroom=<id> role=<role> released=0
 * skipped=2` counts. `recoverInFlightTasks` reads the local task store scoped
 * to the recovered chatroom and role, releases in that store, and any
 * remaining skipped rows are counted with their skip predicate.
 */

import { getFunctionName } from 'convex/server';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { createTaskService } from './task-service.js';
import { api } from '../../../../api.js';
import {
  createInMemoryTaskStateRepository,
  type TaskStateRepository,
} from '../../../infrastructure/inbox/task-state-repository.js';
import { createInMemoryTaskHandoffRepository } from '../infrastructure/repository/task-handoff-repository.js';

const PROJECTION_ENDPOINT = getFunctionName(api.daemon.taskProjection.apply);
const RELEASE_MUTATION = getFunctionName(api.tasks.releaseTaskAfterTurnFailure);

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
  options: { wrapRepository?: (repository: TaskStateRepository) => TaskStateRepository } = {}
) {
  const baseRepository = createInMemoryTaskStateRepository();
  for (const status of statuses) baseRepository.upsert(status);
  const repository = options.wrapRepository
    ? options.wrapRepository(baseRepository)
    : baseRepository;
  const facts: Record<string, unknown>[] = [];
  const mutation = vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
    if (getFunctionName(fn as never) === PROJECTION_ENDPOINT) {
      const batch = (args.facts as Record<string, unknown>[]) ?? [];
      facts.push(...batch);
      return { results: batch.map(() => 'applied') };
    }
    return { cleared: true, recorded: true, marked: true, processed: true };
  });
  const query = vi.fn(async () => []);
  const service = createTaskService({
    sessionId: 'session-1',
    machineId: 'machine-1',
    convexUrl: 'http://test:3210',
    configurationService: { get: () => undefined } as never,
    handoffRepository: createInMemoryTaskHandoffRepository() as never,
    taskStateRepository: repository,
    backend: {
      mutation: mutation as never,
      query: query as never,
    },
  });
  return { service, mutation, query, facts };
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

function releaseMutationCalls(mutation: ReturnType<typeof vi.fn>): string[] {
  return mutation.mock.calls
    .map(([fn]) => getFunctionName(fn as never))
    .filter((name) => name === RELEASE_MUTATION);
}

describe('triage: explicit recovery skip accounting', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('tasks for another chatroom are outside the scoped store read', async () => {
    const logs = captureLogs();
    const { service, mutation, facts } = serviceWithStatuses([
      statusRow({ taskId: 'other-a', chatroomId: 'room-2' }),
      statusRow({ taskId: 'other-b', chatroomId: 'room-3' }),
    ]);

    await expect(
      service.recoverInFlightTasks({ chatroomId: 'room-1', role: 'coordinator', mode: 'explicit' })
    ).resolves.toEqual({ released: 0, skipped: 0 });
    await service.flushTaskProjections();
    expect(facts).toEqual([]);
    expect(mutation).not.toHaveBeenCalled();
    expect(skippedLines(logs)).toEqual([]);
    expect(summaryLine(logs)).toContain('statuses=0 released=0 skipped=0');
    service.stopTaskInbox();
  });

  test('a placement-routed in-flight task for the affected room and role is released locally', async () => {
    const logs = captureLogs();
    const { service, mutation, query, facts } = serviceWithStatuses([
      statusRow({ taskId: 'task-routed', chatroomId: 'room-1' }),
    ]);

    await expect(
      service.recoverInFlightTasks({ chatroomId: 'room-1', role: 'coordinator', mode: 'explicit' })
    ).resolves.toEqual({ released: 1, skipped: 0 });
    expect(query).not.toHaveBeenCalled();
    expect(service.listTasksForRole('room-1', 'coordinator')).toMatchObject([
      { taskId: 'task-routed', status: 'pending' },
    ]);
    await service.flushTaskProjections();
    expect(facts).toEqual([
      expect.objectContaining({
        taskId: 'task-routed',
        status: 'pending',
        assignedTo: 'coordinator',
      }),
    ]);
    expect(releaseMutationCalls(mutation)).toEqual([]);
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

  test('a local release refusal counts as skipped and still reports complete', async () => {
    const logs = captureLogs();
    const { service, mutation, facts } = serviceWithStatuses(
      [
        statusRow({ taskId: 'stale-header', chatroomId: 'room-1' }),
        statusRow({ taskId: 'other-room', chatroomId: 'room-2' }),
      ],
      {
        wrapRepository: (repository) => ({
          ...repository,
          releaseTaskLocally: () => ({ kind: 'already-pending', updatedAt: 3_000 }),
        }),
      }
    );

    await expect(
      service.recoverInFlightTasks({ chatroomId: 'room-1', role: 'coordinator', mode: 'explicit' })
    ).resolves.toEqual({ released: 0, skipped: 1 });
    await service.flushTaskProjections();
    expect(facts).toEqual([]);
    expect(releaseMutationCalls(mutation)).toEqual([]);
    expect(skippedLines(logs)).toEqual([
      expect.stringContaining('task=stale-header taskChatroom=room-1'),
    ]);
    expect(skippedLines(logs)[0]).toContain('predicate=release_refused');
    expect(summaryLine(logs)).toContain('statuses=1 released=0 skipped=1');
    service.stopTaskInbox();
  });
});
