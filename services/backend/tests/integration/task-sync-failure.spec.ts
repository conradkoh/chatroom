/**
 * Daemon task-status sync failure record: the two machine-owner reporting
 * mutations, the projection clear rules, the read paths, and the
 * no-derived-write contract.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import type {
  TaskProjectionFact,
  TaskSyncFailure,
} from '../../src/domain/entities/task-projection';
import { t } from '../../test.setup';
import {
  createBuilderEntryDuoChatroom,
  createTestSession,
  registerMachineWithDaemon,
  setupRemoteAgentConfig,
} from '../helpers/integration';

type TestSessionId = Awaited<ReturnType<typeof createTestSession>>['sessionId'];

/** Base revision above any ingress task write in the suite. */
const TASK_REVISION = Date.now() + 60_000;

async function seed(tag: string) {
  const { sessionId } = await createTestSession(`task-sync-failure-${tag}`);
  const chatroomId = await createBuilderEntryDuoChatroom(sessionId);
  const machineId = `task-sync-failure-${tag}-machine`;
  await registerMachineWithDaemon(sessionId, machineId);
  await setupRemoteAgentConfig(sessionId, chatroomId, machineId, 'builder');
  return { sessionId, chatroomId, machineId };
}

async function createBuilderTask(
  sessionId: TestSessionId,
  chatroomId: Id<'chatroom_rooms'>
): Promise<Id<'chatroom_tasks'>> {
  const { taskId } = await t.mutation(api.tasks.createTask, {
    sessionId,
    chatroomId,
    content: 'Sync failure task',
    createdBy: 'user',
  });
  await t.run((ctx) => ctx.db.patch('chatroom_tasks', taskId, { assignedTo: 'builder' }));
  return taskId;
}

/** Creates a pending entry-point task through the user message ingress path. */
async function createEntryTask(
  sessionId: TestSessionId,
  chatroomId: Id<'chatroom_rooms'>
): Promise<Id<'chatroom_tasks'>> {
  const before = await t.run((ctx) =>
    ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
  await t.mutation(api.messages.sendMessage, {
    sessionId,
    chatroomId,
    senderRole: 'user',
    content: 'Task from user',
    type: 'message',
  });
  const after = await t.run((ctx) =>
    ctx.db
      .query('chatroom_tasks')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
  const created = after.find((task) => !before.some((row) => row._id === task._id));
  if (!created) throw new Error('task was not created');
  return created._id;
}

function fact(
  machineId: string,
  taskId: Id<'chatroom_tasks'>,
  overrides: Partial<TaskProjectionFact> = {}
): TaskProjectionFact {
  return {
    machineId,
    taskId,
    status: 'acknowledged',
    updatedAt: TASK_REVISION + 10,
    assignedTo: 'builder',
    ...overrides,
  };
}

async function applyFact(
  sessionId: TestSessionId,
  machineId: string,
  taskId: Id<'chatroom_tasks'>,
  overrides: Partial<TaskProjectionFact> = {}
): Promise<string | undefined> {
  const result = await t.mutation(api.daemon.taskProjection.apply, {
    sessionId,
    machineId,
    facts: [fact(machineId, taskId, overrides)],
  });
  return result.results[0];
}

function failure(overrides: Partial<TaskSyncFailure> = {}): TaskSyncFailure {
  return {
    state: 'retrying',
    reason: 'send_error',
    error: 'Error: transport closed',
    attempts: 1,
    firstFailureAt: 1_000,
    lastAttemptAt: 1_000,
    ...overrides,
  };
}

async function recordSyncFailure(args: {
  sessionId: SessionId;
  machineId: string;
  taskId: Id<'chatroom_tasks'>;
  failure?: TaskSyncFailure;
  revision?: number;
  daemonStatus?: TaskProjectionFact['status'];
}) {
  return await t.mutation(api.daemon.taskStatus.recordSyncFailure, {
    sessionId: args.sessionId,
    machineId: args.machineId,
    taskId: args.taskId,
    failure: args.failure ?? failure(),
    revision: args.revision ?? TASK_REVISION + 1_000,
    daemonStatus: args.daemonStatus ?? 'in_progress',
  });
}

async function clearSyncFailure(args: {
  sessionId: SessionId;
  machineId: string;
  taskId: Id<'chatroom_tasks'>;
  expectedReason?: TaskSyncFailure['reason'];
  expectedFirstFailureAt?: number;
}) {
  return await t.mutation(api.daemon.taskStatus.clearSyncFailure, {
    sessionId: args.sessionId,
    machineId: args.machineId,
    taskId: args.taskId,
    ...(args.expectedReason === undefined ? {} : { expectedReason: args.expectedReason }),
    ...(args.expectedFirstFailureAt === undefined
      ? {}
      : { expectedFirstFailureAt: args.expectedFirstFailureAt }),
  });
}

const readSyncFailure = async (taskId: Id<'chatroom_tasks'>) =>
  (await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId)))?.syncFailure;

/** Task and derived projections a sync-failure write must leave unchanged. */
async function readSideEffects(taskId: Id<'chatroom_tasks'>, chatroomId: Id<'chatroom_rooms'>) {
  return await t.run(async (ctx) => {
    const task = await ctx.db.get('chatroom_tasks', taskId);
    if (!task) throw new Error('task missing');
    const { syncFailure: _syncFailure, ...taskWithoutSyncFailure } = task;
    const header = await ctx.db
      .query('chatroom_activeTaskHeaders')
      .withIndex('by_taskId', (q) => q.eq('taskId', taskId))
      .first();
    const counts = await ctx.db
      .query('chatroom_taskCounts')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .first();
    const signals = await ctx.db
      .query('chatroom_timelineTaskStatusSignals')
      .withIndex('by_chatroom_signalKey', (q) => q.eq('chatroomId', chatroomId))
      .collect();
    const message =
      task.sourceMessageId === undefined
        ? null
        : await ctx.db.get('chatroom_messages', task.sourceMessageId);
    return { task: taskWithoutSyncFailure, header, counts, signals, message };
  });
}

describe('daemon task status sync failure', () => {
  test('recordSyncFailure stores one record and a later report replaces it', async () => {
    const { sessionId, chatroomId, machineId } = await seed('replace');
    const taskId = await createBuilderTask(sessionId, chatroomId);

    const first = failure();
    const firstResult = await recordSyncFailure({
      sessionId,
      machineId,
      taskId,
      failure: first,
    });
    expect(firstResult).toEqual({ recorded: true });
    expect(await readSyncFailure(taskId)).toEqual(first);

    const second = failure({
      state: 'failed',
      reason: 'backend_rejected',
      error: 'daemon.taskProjection.apply returned rejected',
      attempts: 3,
      firstFailureAt: 1_000,
      lastAttemptAt: 2_000,
    });
    const secondResult = await recordSyncFailure({
      sessionId,
      machineId,
      taskId,
      failure: second,
      revision: TASK_REVISION + 1_010,
      daemonStatus: 'completed',
    });
    expect(secondResult).toEqual({ recorded: true });
    expect(await readSyncFailure(taskId)).toEqual(second);
  });

  test('recordSyncFailure drops a report at or behind the row revision', async () => {
    const { sessionId, chatroomId, machineId } = await seed('position');
    const taskId = await createEntryTask(sessionId, chatroomId);
    expect(await applyFact(sessionId, machineId, taskId, { updatedAt: TASK_REVISION + 200 })).toBe(
      'applied'
    );

    const atRevision = await recordSyncFailure({
      sessionId,
      machineId,
      taskId,
      revision: TASK_REVISION + 200,
    });
    expect(atRevision).toEqual({ recorded: false });
    expect(await readSyncFailure(taskId)).toBeUndefined();

    const behind = await recordSyncFailure({
      sessionId,
      machineId,
      taskId,
      revision: TASK_REVISION + 100,
    });
    expect(behind).toEqual({ recorded: false });
    expect(await readSyncFailure(taskId)).toBeUndefined();

    const ahead = await recordSyncFailure({
      sessionId,
      machineId,
      taskId,
      revision: TASK_REVISION + 300,
    });
    expect(ahead).toEqual({ recorded: true });
    expect(await readSyncFailure(taskId)).toEqual(failure());
  });

  test('recordSyncFailure refuses an invalid revision without a write', async () => {
    const { sessionId, chatroomId, machineId } = await seed('invalid-revision');
    const taskId = await createBuilderTask(sessionId, chatroomId);

    for (const revision of [-1, 1.5]) {
      expect(await recordSyncFailure({ sessionId, machineId, taskId, revision })).toEqual({
        recorded: false,
      });
      expect(await readSyncFailure(taskId)).toBeUndefined();
    }
  });

  test('recordSyncFailure caps the stored error text at 500 characters', async () => {
    const { sessionId, chatroomId, machineId } = await seed('error-cap');
    const taskId = await createBuilderTask(sessionId, chatroomId);

    expect(
      await recordSyncFailure({
        sessionId,
        machineId,
        taskId,
        failure: failure({ error: 'E'.repeat(600) }),
      })
    ).toEqual({ recorded: true });
    expect(await readSyncFailure(taskId)).toEqual(failure({ error: 'E'.repeat(500) }));
  });

  test('recordSyncFailure records superseded failures and clears when the statuses match', async () => {
    const { sessionId, chatroomId, machineId } = await seed('superseded');
    const taskId = await createEntryTask(sessionId, chatroomId);
    expect(await applyFact(sessionId, machineId, taskId, { updatedAt: TASK_REVISION + 10 })).toBe(
      'applied'
    );

    const differing = await recordSyncFailure({
      sessionId,
      machineId,
      taskId,
      failure: failure({ state: 'failed', reason: 'superseded', error: 'ignored' }),
      revision: TASK_REVISION + 20,
      daemonStatus: 'in_progress',
    });
    expect(differing).toEqual({ recorded: true });
    expect(await readSyncFailure(taskId)).toEqual({
      state: 'failed',
      reason: 'superseded',
      error: 'Convex status acknowledged differs from daemon status in_progress',
      attempts: 1,
      firstFailureAt: 1_000,
      lastAttemptAt: 1_000,
    });

    const matched = await recordSyncFailure({
      sessionId,
      machineId,
      taskId,
      failure: failure({ state: 'failed', reason: 'superseded' }),
      revision: TASK_REVISION + 30,
      daemonStatus: 'acknowledged',
    });
    expect(matched).toEqual({ recorded: false });
    expect(await readSyncFailure(taskId)).toBeUndefined();

    const absent = await recordSyncFailure({
      sessionId,
      machineId,
      taskId,
      failure: failure({ state: 'failed', reason: 'superseded' }),
      revision: TASK_REVISION + 40,
      daemonStatus: 'acknowledged',
    });
    expect(absent).toEqual({ recorded: false });
    expect(await readSyncFailure(taskId)).toBeUndefined();
  });

  test('recordSyncFailure refuses unauthorized, foreign, unrouted, and missing tasks without a write', async () => {
    const { sessionId, chatroomId, machineId } = await seed('refuse');
    const taskId = await createEntryTask(sessionId, chatroomId);
    expect(await applyFact(sessionId, machineId, taskId, { updatedAt: TASK_REVISION + 10 })).toBe(
      'applied'
    );

    await expect(
      recordSyncFailure({
        sessionId: 'no-such-session' as SessionId,
        machineId,
        taskId,
      })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHENTICATED' } });
    expect(await readSyncFailure(taskId)).toBeUndefined();

    const { sessionId: otherSessionId } = await createTestSession('task-sync-failure-other-user');
    const foreignMachineId = 'task-sync-failure-foreign-machine';
    await registerMachineWithDaemon(otherSessionId, foreignMachineId);

    // The session owner does not own this machine.
    await expect(
      recordSyncFailure({
        sessionId,
        machineId: foreignMachineId,
        taskId,
      })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHORIZED_MACHINE' } });
    expect(await readSyncFailure(taskId)).toBeUndefined();

    // The other user's machine cannot report on this user's task.
    const foreignUser = await recordSyncFailure({
      sessionId: otherSessionId,
      machineId: foreignMachineId,
      taskId,
    });
    expect(foreignUser).toEqual({ recorded: false });
    expect(await readSyncFailure(taskId)).toBeUndefined();

    // A task assigned to a role with no placement on this machine.
    const unroutedTaskId = await createBuilderTask(sessionId, chatroomId);
    await t.run((ctx) => ctx.db.patch('chatroom_tasks', unroutedTaskId, { assignedTo: 'planner' }));
    const unrouted = await recordSyncFailure({
      sessionId,
      machineId,
      taskId: unroutedTaskId,
    });
    expect(unrouted).toEqual({ recorded: false });
    expect(await readSyncFailure(unroutedTaskId)).toBeUndefined();

    const missingTaskId = await createBuilderTask(sessionId, chatroomId);
    await t.run((ctx) => ctx.db.delete('chatroom_tasks', missingTaskId));
    const missing = await recordSyncFailure({
      sessionId,
      machineId,
      taskId: missingTaskId,
    });
    expect(missing).toEqual({ recorded: false });

    // The control task remains writable and still has no record.
    const control = await recordSyncFailure({ sessionId, machineId, taskId });
    expect(control).toEqual({ recorded: true });
    expect(await readSyncFailure(taskId)).toEqual(failure());
  });

  test('applyTaskProjection clears syncFailure on applied, duplicate, and equal-status stale', async () => {
    const appliedSeed = await seed('apply-clear');
    const appliedTaskId = await createEntryTask(appliedSeed.sessionId, appliedSeed.chatroomId);
    expect(
      await applyFact(appliedSeed.sessionId, appliedSeed.machineId, appliedTaskId, {
        updatedAt: TASK_REVISION + 10,
      })
    ).toBe('applied');
    expect(
      (
        await recordSyncFailure({
          sessionId: appliedSeed.sessionId,
          machineId: appliedSeed.machineId,
          taskId: appliedTaskId,
        })
      ).recorded
    ).toBe(true);
    expect(
      await applyFact(appliedSeed.sessionId, appliedSeed.machineId, appliedTaskId, {
        status: 'in_progress',
        updatedAt: TASK_REVISION + 100,
        startedAt: TASK_REVISION + 100,
      })
    ).toBe('applied');
    expect(await readSyncFailure(appliedTaskId)).toBeUndefined();

    const duplicateSeed = await seed('duplicate-clear');
    const duplicateTaskId = await createEntryTask(
      duplicateSeed.sessionId,
      duplicateSeed.chatroomId
    );
    expect(
      await applyFact(duplicateSeed.sessionId, duplicateSeed.machineId, duplicateTaskId, {
        updatedAt: TASK_REVISION + 10,
      })
    ).toBe('applied');
    await recordSyncFailure({
      sessionId: duplicateSeed.sessionId,
      machineId: duplicateSeed.machineId,
      taskId: duplicateTaskId,
    });
    expect(await readSyncFailure(duplicateTaskId)).toEqual(failure());
    expect(
      await applyFact(duplicateSeed.sessionId, duplicateSeed.machineId, duplicateTaskId, {
        updatedAt: TASK_REVISION + 10,
      })
    ).toBe('duplicate');
    expect(await readSyncFailure(duplicateTaskId)).toBeUndefined();

    const staleMatchSeed = await seed('stale-match');
    const staleMatchTaskId = await createEntryTask(
      staleMatchSeed.sessionId,
      staleMatchSeed.chatroomId
    );
    expect(
      await applyFact(staleMatchSeed.sessionId, staleMatchSeed.machineId, staleMatchTaskId, {
        updatedAt: TASK_REVISION + 100,
      })
    ).toBe('applied');
    await recordSyncFailure({
      sessionId: staleMatchSeed.sessionId,
      machineId: staleMatchSeed.machineId,
      taskId: staleMatchTaskId,
    });
    expect(await readSyncFailure(staleMatchTaskId)).toEqual(failure());
    expect(
      await applyFact(staleMatchSeed.sessionId, staleMatchSeed.machineId, staleMatchTaskId, {
        status: 'acknowledged',
        updatedAt: TASK_REVISION + 50,
      })
    ).toBe('stale');
    expect(await readSyncFailure(staleMatchTaskId)).toBeUndefined();
  });

  test('applyTaskProjection keeps syncFailure on a stale fact with a differing status', async () => {
    const staleSeed = await seed('stale-differ');
    const staleTaskId = await createEntryTask(staleSeed.sessionId, staleSeed.chatroomId);
    expect(
      await applyFact(staleSeed.sessionId, staleSeed.machineId, staleTaskId, {
        updatedAt: TASK_REVISION + 200,
      })
    ).toBe('applied');
    await recordSyncFailure({
      sessionId: staleSeed.sessionId,
      machineId: staleSeed.machineId,
      taskId: staleTaskId,
    });
    expect(
      await applyFact(staleSeed.sessionId, staleSeed.machineId, staleTaskId, {
        status: 'pending',
        updatedAt: TASK_REVISION + 100,
      })
    ).toBe('stale');
    expect(await readSyncFailure(staleTaskId)).toEqual(failure());

    // Terminal row: a matching stale status clears, a differing one keeps the record.
    const terminalMatchSeed = await seed('terminal-match');
    const terminalMatchTaskId = await createEntryTask(
      terminalMatchSeed.sessionId,
      terminalMatchSeed.chatroomId
    );
    expect(
      await applyFact(
        terminalMatchSeed.sessionId,
        terminalMatchSeed.machineId,
        terminalMatchTaskId,
        {
          updatedAt: TASK_REVISION + 10,
        }
      )
    ).toBe('applied');
    expect(
      await applyFact(
        terminalMatchSeed.sessionId,
        terminalMatchSeed.machineId,
        terminalMatchTaskId,
        {
          status: 'completed',
          updatedAt: TASK_REVISION + 200,
          completedAt: TASK_REVISION + 200,
        }
      )
    ).toBe('applied');
    await recordSyncFailure({
      sessionId: terminalMatchSeed.sessionId,
      machineId: terminalMatchSeed.machineId,
      taskId: terminalMatchTaskId,
      daemonStatus: 'completed',
    });
    expect(
      await applyFact(
        terminalMatchSeed.sessionId,
        terminalMatchSeed.machineId,
        terminalMatchTaskId,
        {
          status: 'completed',
          updatedAt: TASK_REVISION + 300,
        }
      )
    ).toBe('stale');
    expect(await readSyncFailure(terminalMatchTaskId)).toBeUndefined();

    const terminalDifferSeed = await seed('terminal-differ');
    const terminalDifferTaskId = await createEntryTask(
      terminalDifferSeed.sessionId,
      terminalDifferSeed.chatroomId
    );
    expect(
      await applyFact(
        terminalDifferSeed.sessionId,
        terminalDifferSeed.machineId,
        terminalDifferTaskId,
        {
          updatedAt: TASK_REVISION + 10,
        }
      )
    ).toBe('applied');
    expect(
      await applyFact(
        terminalDifferSeed.sessionId,
        terminalDifferSeed.machineId,
        terminalDifferTaskId,
        {
          status: 'completed',
          updatedAt: TASK_REVISION + 200,
          completedAt: TASK_REVISION + 200,
        }
      )
    ).toBe('applied');
    await recordSyncFailure({
      sessionId: terminalDifferSeed.sessionId,
      machineId: terminalDifferSeed.machineId,
      taskId: terminalDifferTaskId,
      daemonStatus: 'completed',
    });
    expect(
      await applyFact(
        terminalDifferSeed.sessionId,
        terminalDifferSeed.machineId,
        terminalDifferTaskId,
        {
          status: 'in_progress',
          updatedAt: TASK_REVISION + 300,
        }
      )
    ).toBe('stale');
    expect(await readSyncFailure(terminalDifferTaskId)).toEqual(failure());
  });

  test('clearSyncFailure clears only when expectedReason and expectedFirstFailureAt match', async () => {
    const { sessionId, chatroomId, machineId } = await seed('clear');
    const taskId = await createEntryTask(sessionId, chatroomId);
    expect(await applyFact(sessionId, machineId, taskId, { updatedAt: TASK_REVISION + 10 })).toBe(
      'applied'
    );

    const recorded = failure({
      state: 'failed',
      reason: 'backend_rejected',
      error: 'daemon.taskProjection.apply returned rejected',
      attempts: 2,
      firstFailureAt: 1_000,
      lastAttemptAt: 2_000,
    });
    expect(
      await recordSyncFailure({
        sessionId,
        machineId,
        taskId,
        failure: recorded,
      })
    ).toEqual({ recorded: true });
    expect(await readSyncFailure(taskId)).toEqual(recorded);

    const reasonMismatch = await clearSyncFailure({
      sessionId,
      machineId,
      taskId,
      expectedReason: 'send_error',
      expectedFirstFailureAt: 1_000,
    });
    expect(reasonMismatch).toEqual({ cleared: false });
    expect(await readSyncFailure(taskId)).toEqual(recorded);

    const timeMismatch = await clearSyncFailure({
      sessionId,
      machineId,
      taskId,
      expectedReason: 'backend_rejected',
      expectedFirstFailureAt: 999,
    });
    expect(timeMismatch).toEqual({ cleared: false });
    expect(await readSyncFailure(taskId)).toEqual(recorded);

    const matched = await clearSyncFailure({
      sessionId,
      machineId,
      taskId,
      expectedReason: 'backend_rejected',
      expectedFirstFailureAt: 1_000,
    });
    expect(matched).toEqual({ cleared: true });
    expect(await readSyncFailure(taskId)).toBeUndefined();

    expect(
      await clearSyncFailure({
        sessionId,
        machineId,
        taskId,
        expectedReason: 'backend_rejected',
        expectedFirstFailureAt: 1_000,
      })
    ).toEqual({ cleared: false });

    // An unconditional clear resolves an existing record.
    await recordSyncFailure({
      sessionId,
      machineId,
      taskId,
      revision: TASK_REVISION + 1_010,
    });
    expect(await clearSyncFailure({ sessionId, machineId, taskId })).toEqual({ cleared: true });
    expect(await readSyncFailure(taskId)).toBeUndefined();
  });

  test('clearSyncFailure refuses unauthorized, foreign, unrouted, and missing tasks', async () => {
    const { sessionId, chatroomId, machineId } = await seed('clear-refuse');
    const taskId = await createEntryTask(sessionId, chatroomId);
    expect(await applyFact(sessionId, machineId, taskId, { updatedAt: TASK_REVISION + 10 })).toBe(
      'applied'
    );
    const record = failure({
      state: 'failed',
      reason: 'backend_rejected',
      attempts: 2,
      firstFailureAt: 1_000,
      lastAttemptAt: 2_000,
    });
    expect(await recordSyncFailure({ sessionId, machineId, taskId, failure: record })).toEqual({
      recorded: true,
    });

    await expect(
      clearSyncFailure({ sessionId: 'no-such-session' as SessionId, machineId, taskId })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHENTICATED' } });

    const { sessionId: otherSessionId } = await createTestSession('task-sync-failure-clear-other');
    const foreignMachineId = 'task-sync-failure-clear-foreign-machine';
    await registerMachineWithDaemon(otherSessionId, foreignMachineId);
    await expect(
      clearSyncFailure({ sessionId, machineId: foreignMachineId, taskId })
    ).rejects.toMatchObject({ data: { code: 'NOT_AUTHORIZED_MACHINE' } });

    // The other user's machine cannot clear this task's record.
    expect(
      await clearSyncFailure({
        sessionId: otherSessionId,
        machineId: foreignMachineId,
        taskId,
        expectedReason: 'backend_rejected',
        expectedFirstFailureAt: 1_000,
      })
    ).toEqual({ cleared: false });

    // A task reassigned to a role with no placement on this machine cannot clear.
    const unroutedTaskId = await createBuilderTask(sessionId, chatroomId);
    expect(await recordSyncFailure({ sessionId, machineId, taskId: unroutedTaskId })).toEqual({
      recorded: true,
    });
    await t.run((ctx) => ctx.db.patch('chatroom_tasks', unroutedTaskId, { assignedTo: 'planner' }));
    expect(await clearSyncFailure({ sessionId, machineId, taskId: unroutedTaskId })).toEqual({
      cleared: false,
    });
    expect(await readSyncFailure(unroutedTaskId)).toEqual(failure());

    const missingTaskId = await createBuilderTask(sessionId, chatroomId);
    await t.run((ctx) => ctx.db.delete('chatroom_tasks', missingTaskId));
    expect(await clearSyncFailure({ sessionId, machineId, taskId: missingTaskId })).toEqual({
      cleared: false,
    });

    // No refusal cleared or changed the record.
    expect(await readSyncFailure(taskId)).toEqual(record);

    // An expectation applies only when provided; a matching one clears.
    expect(
      await clearSyncFailure({ sessionId, machineId, taskId, expectedReason: 'backend_rejected' })
    ).toEqual({ cleared: true });
    expect(await readSyncFailure(taskId)).toBeUndefined();

    expect(
      await recordSyncFailure({
        sessionId,
        machineId,
        taskId,
        failure: record,
        revision: TASK_REVISION + 1_010,
      })
    ).toEqual({ recorded: true });
    expect(
      await clearSyncFailure({ sessionId, machineId, taskId, expectedFirstFailureAt: 1_000 })
    ).toEqual({ cleared: true });
    expect(await readSyncFailure(taskId)).toBeUndefined();
  });

  test('task queries and daemon debug return the sync failure', async () => {
    const { sessionId, chatroomId, machineId } = await seed('reads');
    const taskId = await createBuilderTask(sessionId, chatroomId);
    const record = failure({
      state: 'failed',
      reason: 'invalid_fact',
      error: 'ArgumentValidationError: bad fact',
      attempts: 2,
      firstFailureAt: 1_000,
      lastAttemptAt: 1_500,
    });
    expect(await recordSyncFailure({ sessionId, machineId, taskId, failure: record })).toEqual({
      recorded: true,
    });

    const listed = await t.query(api.tasks.listTasks, {
      sessionId,
      chatroomId,
      statusFilter: 'active',
    });
    expect(listed.find((row) => row._id === taskId)?.syncFailure).toEqual(record);

    const single = await t.query(api.tasks.getTask, { sessionId, chatroomId, taskId });
    expect(single?.syncFailure).toEqual(record);

    const byIds = await t.query(api.tasks.getTasksByIds, { sessionId, taskIds: [taskId] });
    expect(byIds).toHaveLength(1);
    expect(byIds[0]?.syncFailure).toEqual(record);

    const debug = await t.query(api.daemon.chatroom.debug, {
      sessionId,
      machineId,
      chatroomId,
    });
    const debugRow = debug.models.chatroom_tasks.rows.find((row) => row._id === taskId);
    expect(debugRow?.syncFailure).toEqual(record);
  });

  test('sync failure mutations write no derived projections or message links', async () => {
    const { sessionId, chatroomId, machineId } = await seed('side-effects');
    const taskId = await createEntryTask(sessionId, chatroomId);
    expect(await applyFact(sessionId, machineId, taskId, { updatedAt: TASK_REVISION + 10 })).toBe(
      'applied'
    );

    const before = await readSideEffects(taskId, chatroomId);
    expect(before.header).not.toBeNull();
    expect(before.counts).not.toBeNull();
    expect(before.message?.acknowledgedAt).toBe(TASK_REVISION + 10);

    expect(await recordSyncFailure({ sessionId, machineId, taskId })).toEqual({ recorded: true });
    expect(await readSyncFailure(taskId)).toEqual(failure());
    expect(await readSideEffects(taskId, chatroomId)).toEqual(before);

    expect(
      await clearSyncFailure({
        sessionId,
        machineId,
        taskId,
        expectedReason: 'send_error',
        expectedFirstFailureAt: 1_000,
      })
    ).toEqual({ cleared: true });
    expect(await readSyncFailure(taskId)).toBeUndefined();
    expect(await readSideEffects(taskId, chatroomId)).toEqual(before);
  });
});
