/**
 * Integration tests for chatroom completion lifecycle.
 */

import { ConvexError } from 'convex/values';
import type { SessionId } from 'convex-helpers/server/sessions';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { t } from '../test.setup';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';

async function createTestSession(id: string) {
  const login = await t.mutation(api.auth.loginAnon, { sessionId: id as SessionId });
  expect(login.success).toBe(true);
  return { sessionId: id as SessionId, userId: login.userId as Id<'users'> };
}

async function createChatroom(sessionId: SessionId): Promise<Id<'chatroom_rooms'>> {
  return await t.mutation(api.chatrooms.create, {
    sessionId,
    teamId: 'duo',
    teamName: 'Duo Team',
    teamRoles: ['planner', 'builder'],
    teamEntryPoint: 'planner',
  });
}

describe('chatroom complete lifecycle', () => {
  test('complete disables prompts and marks chatroom completed', async () => {
    const { sessionId, userId } = await createTestSession('complete-disables-prompts');
    const chatroomId = await createChatroom(sessionId);

    const now = Date.now();
    await t.run(async (ctx) => {
      await ctx.db.insert('chatroom_scheduledPrompts', {
        chatroomId,
        prompt: 'prompt 1',
        scheduleKind: 'interval',
        intervalMinutes: 30,
        disabledReason: undefined,
        isRunnable: true,
        nextRunAt: now + 60_000,
        createdBy: userId,
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert('chatroom_scheduledPrompts', {
        chatroomId,
        prompt: 'prompt 2',
        scheduleKind: 'daily',
        hourUTC: 9,
        minuteUTC: 0,
        disabledReason: undefined,
        isRunnable: true,
        nextRunAt: now + 120_000,
        createdBy: userId,
        createdAt: now,
        updatedAt: now,
      });
    });

    const result = await t.mutation(api.chatrooms.complete, {
      sessionId,
      chatroomId,
    });
    expect(result).toEqual({ success: true, disabledPromptCount: 2, cleanup: null });

    // Verify prompts are disabled by completion
    const prompts = await t.run(async (ctx) => {
      return await ctx.db
        .query('chatroom_scheduledPrompts')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect();
    });
    for (const p of prompts) {
      expect(p.disabledReason).toBe('archive');
      expect(p.isRunnable).toBe(false);
    }

    // Verify chatroom is completed
    const chatroom = await t.run(async (ctx) => {
      return await ctx.db.get('chatroom_rooms', chatroomId);
    });
    expect(chatroom!.status).toBe('completed');
  });

  test('getLifecycleImpacts before and after complete', async () => {
    const { sessionId, userId } = await createTestSession('complete-impacts-before-after');
    const chatroomId = await createChatroom(sessionId);

    const now = Date.now();
    await t.run(async (ctx) => {
      await ctx.db.insert('chatroom_scheduledPrompts', {
        chatroomId,
        prompt: 'active prompt',
        scheduleKind: 'interval',
        intervalMinutes: 30,
        disabledReason: undefined,
        isRunnable: true,
        nextRunAt: now + 60_000,
        createdBy: userId,
        createdAt: now,
        updatedAt: now,
      });
    });

    // Check impacts before complete
    const before = await t.query(api.chatrooms.getLifecycleImpacts, {
      sessionId,
      chatroomId,
      action: 'complete',
    });
    expect(before.impacts).toEqual([{ kind: 'scheduled_prompt', count: 1 }]);

    // Complete
    await t.mutation(api.chatrooms.complete, { sessionId, chatroomId });

    // Check impacts after complete
    const after = await t.query(api.chatrooms.getLifecycleImpacts, {
      sessionId,
      chatroomId,
      action: 'complete',
    });
    expect(after.impacts).toEqual([]);
  });

  test('updateStatus no longer accepts completed', async () => {
    const { sessionId } = await createTestSession('complete-update-status-valid');
    const chatroomId = await createChatroom(sessionId);

    // updateStatus with 'active' still works
    await t.mutation(api.chatrooms.updateStatus, {
      sessionId,
      chatroomId,
      status: 'active',
    });

    // @ts-expect-error — 'completed' is no longer a valid arg
    const promise = t.mutation(api.chatrooms.updateStatus, {
      sessionId,
      chatroomId,
      status: 'completed',
    });
    await expect(promise).rejects.toThrow();
  });

  test('deprecated archive alias returns the same result and writes as complete', async () => {
    const { sessionId, userId } = await createTestSession('complete-archive-alias');
    const completeRoom = await createChatroom(sessionId);
    const archiveRoom = await createChatroom(sessionId);
    const now = Date.now();
    for (const chatroomId of [completeRoom, archiveRoom]) {
      await t.run(async (ctx) => {
        await ctx.db.insert('chatroom_scheduledPrompts', {
          chatroomId,
          prompt: 'active prompt',
          scheduleKind: 'interval',
          intervalMinutes: 30,
          disabledReason: undefined,
          isRunnable: true,
          nextRunAt: now + 60_000,
          createdBy: userId,
          createdAt: now,
          updatedAt: now,
        });
      });
    }

    const viaComplete = await t.mutation(api.chatrooms.complete, {
      sessionId,
      chatroomId: completeRoom,
    });
    const viaArchive = await t.mutation(api.chatrooms.archive, {
      sessionId,
      chatroomId: archiveRoom,
    });

    expect(viaComplete).toEqual({ success: true, disabledPromptCount: 1, cleanup: null });
    expect(viaArchive).toEqual(viaComplete);
    const statuses = await t.run(async (ctx) => {
      const a = await ctx.db.get('chatroom_rooms', completeRoom);
      const b = await ctx.db.get('chatroom_rooms', archiveRoom);
      return [a?.status, b?.status];
    });
    expect(statuses).toEqual(['completed', 'completed']);
  });

  test('getLifecycleImpacts accepts complete and deprecated archive, then echoes the action', async () => {
    const { sessionId, userId } = await createTestSession('complete-impacts-echo');
    const chatroomId = await createChatroom(sessionId);
    const now = Date.now();
    await t.run(async (ctx) => {
      await ctx.db.insert('chatroom_scheduledPrompts', {
        chatroomId,
        prompt: 'active prompt',
        scheduleKind: 'interval',
        intervalMinutes: 30,
        disabledReason: undefined,
        isRunnable: true,
        nextRunAt: now + 60_000,
        createdBy: userId,
        createdAt: now,
        updatedAt: now,
      });
    });

    const viaComplete = await t.query(api.chatrooms.getLifecycleImpacts, {
      sessionId,
      chatroomId,
      action: 'complete',
    });
    const viaArchive = await t.query(api.chatrooms.getLifecycleImpacts, {
      sessionId,
      chatroomId,
      action: 'archive',
    });

    expect(viaComplete).toEqual({
      action: 'complete',
      impacts: [{ kind: 'scheduled_prompt', count: 1 }],
    });
    expect(viaArchive).toEqual({
      action: 'archive',
      impacts: [{ kind: 'scheduled_prompt', count: 1 }],
    });
  });
});

describe('ephemeralOnly guard', () => {
  async function captureError(promise: Promise<unknown>) {
    const error = await promise.then(
      () => null,
      (reason: unknown) => reason
    );
    expect(error).toBeInstanceOf(ConvexError);
    return error as { data: { code: string; message: string } };
  }

  test('refuses an owned main chatroom and writes nothing', async () => {
    const { sessionId, userId } = await createTestSession('complete-ephemeral-only-main');
    const chatroomId = await createChatroom(sessionId);
    const now = Date.now();
    await t.run(async (ctx) => {
      await ctx.db.insert('chatroom_scheduledPrompts', {
        chatroomId,
        prompt: 'active prompt',
        scheduleKind: 'interval',
        intervalMinutes: 30,
        disabledReason: undefined,
        isRunnable: true,
        nextRunAt: now + 60_000,
        createdBy: userId,
        createdAt: now,
        updatedAt: now,
      });
    });

    const error = await captureError(
      t.mutation(api.chatrooms.complete, { sessionId, chatroomId, ephemeralOnly: true })
    );
    expect(error.data).toEqual({
      code: 'CHATROOM_NOT_EPHEMERAL',
      message: 'The chatroom is not ephemeral',
    });

    const room = await t.run((ctx) => ctx.db.get('chatroom_rooms', chatroomId));
    expect(room!.status).toBe('active');
    const prompts = await t.run((ctx) =>
      ctx.db
        .query('chatroom_scheduledPrompts')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.disabledReason).toBeUndefined();
    expect(prompts[0]?.isRunnable).toBe(true);
    const inbox = await t.run((ctx) => ctx.db.query('chatroom_machineCommandInbox').collect());
    expect(inbox).toEqual([]);
  });

  test('refuses a completed main chatroom', async () => {
    const { sessionId } = await createTestSession('complete-ephemeral-only-completed-main');
    const chatroomId = await createChatroom(sessionId);
    await t.run((ctx) => ctx.db.patch('chatroom_rooms', chatroomId, { status: 'completed' }));

    const error = await captureError(
      t.mutation(api.chatrooms.complete, { sessionId, chatroomId, ephemeralOnly: true })
    );
    expect(error.data).toEqual({
      code: 'CHATROOM_NOT_EPHEMERAL',
      message: 'The chatroom is not ephemeral',
    });
  });
});

describe('mark as current', () => {
  const T0 = Date.UTC(2026, 0, 15, 14, 0, 0);
  const T1 = T0 + 30 * 60_000;
  const MINUTE = 60_000;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  type PromptSeed = {
    prompt: string;
    scheduleKind: 'interval' | 'daily' | 'once';
    intervalMinutes?: number | undefined;
    hourUTC?: number | undefined;
    minuteUTC?: number | undefined;
    runAt?: number | undefined;
    disabledReason?: 'user' | 'archive' | 'completed' | 'failed' | undefined;
    isRunnable: boolean;
    nextRunAt?: number | undefined;
    lastRunAt?: number | undefined;
    createdAt: number;
    updatedAt: number;
  };

  async function seedPrompt(
    chatroomId: Id<'chatroom_rooms'>,
    userId: Id<'users'>,
    seed: PromptSeed
  ): Promise<Id<'chatroom_scheduledPrompts'>> {
    return await t.run(async (ctx) =>
      ctx.db.insert('chatroom_scheduledPrompts', {
        chatroomId,
        prompt: seed.prompt,
        scheduleKind: seed.scheduleKind,
        intervalMinutes: seed.intervalMinutes,
        hourUTC: seed.hourUTC,
        minuteUTC: seed.minuteUTC,
        runAt: seed.runAt,
        disabledReason: seed.disabledReason,
        isRunnable: seed.isRunnable,
        nextRunAt: seed.nextRunAt,
        lastRunAt: seed.lastRunAt,
        createdBy: userId,
        createdAt: seed.createdAt,
        updatedAt: seed.updatedAt,
      })
    );
  }

  async function promptsOf(chatroomId: Id<'chatroom_rooms'>) {
    return await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_scheduledPrompts')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
  }

  async function promptByText(chatroomId: Id<'chatroom_rooms'>, text: string) {
    const rows = await promptsOf(chatroomId);
    const row = rows.find((p) => p.prompt === text);
    expect(row, `prompt ${text}`).toBeDefined();
    return row!;
  }

  async function captureError(promise: Promise<unknown>) {
    const error = await promise.then(
      () => null,
      (reason: unknown) => reason
    );
    expect(error).toBeInstanceOf(ConvexError);
    // The instanceof check above proves the shape. TypeScript cannot narrow through expect().
    return error as { data: { code: string; message: string } };
  }

  function expectLive(row: Awaited<ReturnType<typeof promptByText>>, nextRunAt: number): void {
    expect(row.disabledReason).toBeUndefined();
    expect(row.isRunnable).toBe(true);
    expect(row.nextRunAt).toBe(nextRunAt);
    expect(row.updatedAt).toBe(T1);
  }

  test('complete then updateStatus restores live prompts and the room', async () => {
    const { sessionId, userId } = await createTestSession('current-live-prompts');
    const chatroomId = await createChatroom(sessionId);
    const futureRunAt = T1 + 3_600_000;

    await seedPrompt(chatroomId, userId, {
      prompt: 'interval prompt',
      scheduleKind: 'interval',
      intervalMinutes: 30,
      isRunnable: true,
      nextRunAt: T0 + 5 * MINUTE,
      lastRunAt: T0 - 25 * MINUTE,
      createdAt: T0,
      updatedAt: T0,
    });
    await seedPrompt(chatroomId, userId, {
      prompt: 'daily prompt',
      scheduleKind: 'daily',
      hourUTC: 9,
      minuteUTC: 0,
      isRunnable: true,
      nextRunAt: T0 + 10 * MINUTE,
      createdAt: T0,
      updatedAt: T0,
    });
    await seedPrompt(chatroomId, userId, {
      prompt: 'future once prompt',
      scheduleKind: 'once',
      runAt: futureRunAt,
      isRunnable: true,
      nextRunAt: futureRunAt,
      createdAt: T0,
      updatedAt: T0,
    });

    await t.mutation(api.chatrooms.complete, { sessionId, chatroomId });
    vi.setSystemTime(T1);
    await t.mutation(api.chatrooms.updateStatus, {
      sessionId,
      chatroomId,
      status: 'active',
    });

    const room = await t.run(async (ctx) => ctx.db.get('chatroom_rooms', chatroomId));
    expect(room!._id).toBe(chatroomId);
    expect(room!.status).toBe('active');
    // Interval keeps lastRunAt cadence: 13:35 + 30m slots land on 14:35 after the 14:05 miss.
    expectLive(await promptByText(chatroomId, 'interval prompt'), T1 + 5 * MINUTE);
    expectLive(await promptByText(chatroomId, 'daily prompt'), Date.UTC(2026, 0, 16, 9, 0, 0));
    expectLive(await promptByText(chatroomId, 'future once prompt'), futureRunAt);
  });

  test('user-disabled and terminal prompts keep their exact state', async () => {
    const { sessionId, userId } = await createTestSession('current-keeps-others');
    const chatroomId = await createChatroom(sessionId);
    const sentinel = T0 - 60_000;

    await seedPrompt(chatroomId, userId, {
      prompt: 'live prompt',
      scheduleKind: 'interval',
      intervalMinutes: 10,
      isRunnable: true,
      nextRunAt: T0 + MINUTE,
      createdAt: T0,
      updatedAt: T0,
    });
    await seedPrompt(chatroomId, userId, {
      prompt: 'user disabled prompt',
      scheduleKind: 'interval',
      intervalMinutes: 10,
      disabledReason: 'user',
      isRunnable: false,
      createdAt: sentinel,
      updatedAt: sentinel,
    });
    await seedPrompt(chatroomId, userId, {
      prompt: 'completed once prompt',
      scheduleKind: 'once',
      runAt: T0 - 120_000,
      disabledReason: 'completed',
      isRunnable: false,
      lastRunAt: T0 - 90_000,
      createdAt: sentinel,
      updatedAt: sentinel,
    });
    await seedPrompt(chatroomId, userId, {
      prompt: 'failed once prompt',
      scheduleKind: 'once',
      runAt: T0 - 120_000,
      disabledReason: 'failed',
      isRunnable: false,
      lastRunAt: T0 - 90_000,
      createdAt: sentinel,
      updatedAt: sentinel,
    });

    await t.mutation(api.chatrooms.complete, { sessionId, chatroomId });
    vi.setSystemTime(T1);
    await t.mutation(api.chatrooms.updateStatus, {
      sessionId,
      chatroomId,
      status: 'active',
    });

    const userDisabled = await promptByText(chatroomId, 'user disabled prompt');
    expect(userDisabled.disabledReason).toBe('user');
    expect(userDisabled.isRunnable).toBe(false);
    expect(userDisabled.nextRunAt).toBeUndefined();
    expect(userDisabled.updatedAt).toBe(sentinel);

    for (const text of ['completed once prompt', 'failed once prompt']) {
      const row = await promptByText(chatroomId, text);
      expect(row.disabledReason).toBe(text === 'completed once prompt' ? 'completed' : 'failed');
      expect(row.isRunnable).toBe(false);
      expect(row.nextRunAt).toBeUndefined();
      expect(row.updatedAt).toBe(sentinel);
      expect(row.lastRunAt).toBe(T0 - 90_000);
    }
  });

  test('a past once prompt lands user-disabled, fires nothing, then edits and enables', async () => {
    const { sessionId, userId } = await createTestSession('current-past-once');
    const chatroomId = await createChatroom(sessionId);

    const pastOnceId = await seedPrompt(chatroomId, userId, {
      prompt: 'past once prompt',
      scheduleKind: 'once',
      runAt: T0 + 10 * MINUTE,
      isRunnable: true,
      nextRunAt: T0 + 10 * MINUTE,
      createdAt: T0,
      updatedAt: T0,
    });

    await t.mutation(api.chatrooms.complete, { sessionId, chatroomId });
    vi.setSystemTime(T1);
    await t.mutation(api.chatrooms.updateStatus, {
      sessionId,
      chatroomId,
      status: 'active',
    });

    let row = await promptByText(chatroomId, 'past once prompt');
    expect(row.disabledReason).toBe('user');
    expect(row.isRunnable).toBe(false);
    expect(row.nextRunAt).toBeUndefined();
    expect(row.updatedAt).toBe(T1);

    await t.mutation(internal.scheduledPrompts.runDue, {});
    const messages = await t.run(async (ctx) =>
      ctx.db
        .query('chatroom_messages')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
    expect(messages).toHaveLength(0);

    await expect(
      t.mutation(api.scheduledPrompts.setEnabled, {
        sessionId,
        scheduledPromptId: pastOnceId,
        enabled: true,
      })
    ).rejects.toThrow(/INVALID_SCHEDULE/);

    const newRunAt = T1 + 3_600_000;
    await t.mutation(api.scheduledPrompts.update, {
      sessionId,
      scheduledPromptId: pastOnceId,
      runAt: newRunAt,
    });
    await t.mutation(api.scheduledPrompts.setEnabled, {
      sessionId,
      scheduledPromptId: pastOnceId,
      enabled: true,
    });

    row = await promptByText(chatroomId, 'past once prompt');
    expect(row.disabledReason).toBeUndefined();
    expect(row.isRunnable).toBe(true);
    expect(row.nextRunAt).toBe(newRunAt);
  });

  test('a once prompt due exactly at restore time lands user-disabled', async () => {
    const { sessionId, userId } = await createTestSession('current-once-due-now');
    const chatroomId = await createChatroom(sessionId);

    await seedPrompt(chatroomId, userId, {
      prompt: 'due once prompt',
      scheduleKind: 'once',
      runAt: T1,
      isRunnable: true,
      nextRunAt: T1,
      createdAt: T0,
      updatedAt: T0,
    });

    await t.mutation(api.chatrooms.complete, { sessionId, chatroomId });
    vi.setSystemTime(T1);
    await t.mutation(api.chatrooms.updateStatus, {
      sessionId,
      chatroomId,
      status: 'active',
    });

    const row = await promptByText(chatroomId, 'due once prompt');
    expect(row.disabledReason).toBe('user');
    expect(row.isRunnable).toBe(false);
    expect(row.nextRunAt).toBeUndefined();
    expect(row.updatedAt).toBe(T1);
  });

  test('an ephemeral child rejects with CONFLICT and stays unchanged', async () => {
    const { sessionId, userId } = await createTestSession('current-ephemeral-refused');
    const parentId = await createChatroom(sessionId);
    const sentinel = T0 - 1000;

    for (const status of ['completed', 'active'] as const) {
      const childId = await t.run(async (ctx) =>
        ctx.db.insert('chatroom_rooms', {
          status,
          ownerId: userId,
          type: 'ephemeral',
          parentChatroomId: parentId,
          name: `child ${status}`,
        })
      );
      await seedPrompt(childId, userId, {
        prompt: `child prompt ${status}`,
        scheduleKind: 'interval',
        intervalMinutes: 10,
        disabledReason: 'archive',
        isRunnable: false,
        createdAt: sentinel,
        updatedAt: sentinel,
      });

      const error = await captureError(
        t.mutation(api.chatrooms.updateStatus, {
          sessionId,
          chatroomId: childId,
          status: 'active',
        })
      );
      expect(error.data).toEqual({
        code: 'CONFLICT',
        message: 'An ephemeral chatroom cannot be marked as current',
      });

      const room = await t.run(async (ctx) => ctx.db.get('chatroom_rooms', childId));
      expect(room!.status).toBe(status);
      const prompt = await promptByText(childId, `child prompt ${status}`);
      expect(prompt.disabledReason).toBe('archive');
      expect(prompt.isRunnable).toBe(false);
      expect(prompt.updatedAt).toBe(sentinel);
    }
  });

  test('restoring a parent leaves a completed ephemeral child completed', async () => {
    const { sessionId, userId } = await createTestSession('current-parent-child-stays');
    const parentId = await createChatroom(sessionId);
    const sentinel = T0 - 1000;

    const childId = await t.run(async (ctx) =>
      ctx.db.insert('chatroom_rooms', {
        status: 'completed',
        ownerId: userId,
        type: 'ephemeral',
        parentChatroomId: parentId,
        name: 'completed child',
      })
    );
    await seedPrompt(childId, userId, {
      prompt: 'child prompt',
      scheduleKind: 'interval',
      intervalMinutes: 10,
      disabledReason: 'archive',
      isRunnable: false,
      createdAt: sentinel,
      updatedAt: sentinel,
    });
    await seedPrompt(parentId, userId, {
      prompt: 'parent prompt',
      scheduleKind: 'interval',
      intervalMinutes: 10,
      isRunnable: true,
      nextRunAt: T0 + MINUTE,
      createdAt: T0,
      updatedAt: T0,
    });

    await t.mutation(api.chatrooms.complete, { sessionId, chatroomId: parentId });
    vi.setSystemTime(T1);
    await t.mutation(api.chatrooms.updateStatus, {
      sessionId,
      chatroomId: parentId,
      status: 'active',
    });

    const parent = await t.run(async (ctx) => ctx.db.get('chatroom_rooms', parentId));
    expect(parent!.status).toBe('active');
    const child = await t.run(async (ctx) => ctx.db.get('chatroom_rooms', childId));
    expect(child!.status).toBe('completed');
    const childPrompt = await promptByText(childId, 'child prompt');
    expect(childPrompt.disabledReason).toBe('archive');
    expect(childPrompt.updatedAt).toBe(sentinel);
  });

  test('a repeat request changes no row', async () => {
    const { sessionId, userId } = await createTestSession('current-repeat-harmless');
    const chatroomId = await createChatroom(sessionId);

    await seedPrompt(chatroomId, userId, {
      prompt: 'interval prompt',
      scheduleKind: 'interval',
      intervalMinutes: 10,
      isRunnable: true,
      nextRunAt: T0 + MINUTE,
      createdAt: T0,
      updatedAt: T0,
    });

    await t.mutation(api.chatrooms.complete, { sessionId, chatroomId });
    vi.setSystemTime(T1);
    await t.mutation(api.chatrooms.updateStatus, {
      sessionId,
      chatroomId,
      status: 'active',
    });
    const before = await promptsOf(chatroomId);

    vi.setSystemTime(T1 + 60 * MINUTE);
    await t.mutation(api.chatrooms.updateStatus, {
      sessionId,
      chatroomId,
      status: 'active',
    });

    expect(await promptsOf(chatroomId)).toEqual(before);
    const room = await t.run(async (ctx) => ctx.db.get('chatroom_rooms', chatroomId));
    expect(room!.status).toBe('active');
  });

  test('an already active room changes nothing, even with a completion-disabled prompt', async () => {
    const { sessionId, userId } = await createTestSession('current-already-active');
    const chatroomId = await createChatroom(sessionId);
    const sentinel = T0 - 1000;

    await seedPrompt(chatroomId, userId, {
      prompt: 'stray completed prompt',
      scheduleKind: 'interval',
      intervalMinutes: 10,
      disabledReason: 'archive',
      isRunnable: false,
      createdAt: sentinel,
      updatedAt: sentinel,
    });
    const before = await promptsOf(chatroomId);

    vi.setSystemTime(T1);
    await t.mutation(api.chatrooms.updateStatus, {
      sessionId,
      chatroomId,
      status: 'active',
    });

    expect(await promptsOf(chatroomId)).toEqual(before);
    const room = await t.run(async (ctx) => ctx.db.get('chatroom_rooms', chatroomId));
    expect(room!.status).toBe('active');
  });

  test('a request without access rejects and changes nothing', async () => {
    const { sessionId, userId } = await createTestSession('current-no-access-owner');
    const chatroomId = await createChatroom(sessionId);

    await seedPrompt(chatroomId, userId, {
      prompt: 'interval prompt',
      scheduleKind: 'interval',
      intervalMinutes: 10,
      isRunnable: true,
      nextRunAt: T0 + MINUTE,
      createdAt: T0,
      updatedAt: T0,
    });
    await t.mutation(api.chatrooms.complete, { sessionId, chatroomId });
    const before = await promptsOf(chatroomId);

    const { sessionId: strangerSessionId } = await createTestSession('current-no-access-stranger');
    vi.setSystemTime(T1);
    const error = await captureError(
      t.mutation(api.chatrooms.updateStatus, {
        sessionId: strangerSessionId,
        chatroomId,
        status: 'active',
      })
    );
    expect(error.data.code).toBe('ACCESS_DENIED');

    expect(await promptsOf(chatroomId)).toEqual(before);
    const room = await t.run(async (ctx) => ctx.db.get('chatroom_rooms', chatroomId));
    expect(room!.status).toBe('completed');
  });
});
