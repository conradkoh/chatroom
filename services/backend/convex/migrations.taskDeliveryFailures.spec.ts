/**
 * Migration: backfillTaskDeliveryFailures
 *
 * Seeds chatroom_taskDeliveryFailures from chatroom_tasks.deliveryFailure. Idempotent: it
 * also removes rows whose task no longer carries a failure.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { t } from '../test.setup';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';

async function createChatroom(id: string): Promise<Id<'chatroom_rooms'>> {
  const sessionId = id as SessionId;
  const login = await t.mutation(api.auth.loginAnon, { sessionId });
  expect(login.success).toBe(true);
  return await t.mutation(api.chatrooms.create, {
    sessionId,
    teamId: 'duo',
    teamName: 'Duo Team',
    teamRoles: ['planner', 'builder'],
    teamEntryPoint: 'builder',
  });
}

/** Force a fresh pass so each test exercises migrateOne for the rows it seeds. */
async function runMigration() {
  return await t.mutation(internal.migrations.backfillTaskDeliveryFailures, {
    cursor: null,
    batchSize: 25,
    reset: true,
  });
}

function seedTask(
  chatroomId: Id<'chatroom_rooms'>,
  fields: { deliveryFailure?: Doc<'chatroom_tasks'>['deliveryFailure']; createdAt: number }
) {
  return t.run(async (ctx) =>
    ctx.db.insert('chatroom_tasks', {
      chatroomId,
      createdBy: 'user',
      content: 'body',
      status: 'pending',
      ...(fields.deliveryFailure === undefined ? {} : { deliveryFailure: fields.deliveryFailure }),
      createdAt: fields.createdAt,
      updatedAt: fields.createdAt,
      queuePosition: 0,
    })
  );
}

/** Reads the projection rows for the given tasks; the suite shares one database across tests. */
function readRows(taskIds: Id<'chatroom_tasks'>[]) {
  return t.run(async (ctx) =>
    (
      await Promise.all(
        taskIds.map((taskId) =>
          ctx.db
            .query('chatroom_taskDeliveryFailures')
            .withIndex('by_taskId', (q) => q.eq('taskId', taskId))
            .collect()
        )
      )
    ).flat()
  );
}

describe('migration: backfillTaskDeliveryFailures', () => {
  test('creates rows only for tasks that carry a delivery failure', async () => {
    const chatroomId = await createChatroom('mig-delivery-failures');
    const retrying = await seedTask(chatroomId, {
      deliveryFailure: { reason: 'delivery_retrying', occurredAt: 1 },
      createdAt: 1,
    });
    const transport = await seedTask(chatroomId, {
      deliveryFailure: { reason: 'injection_not_confirmed', occurredAt: 2 },
      createdAt: 2,
    });
    const clean = await seedTask(chatroomId, { createdAt: 3 });

    await runMigration();

    const rows = await readRows([retrying, transport, clean]);
    const reasonsByTask = new Map(rows.map((row) => [row.taskId, row.reason]));
    expect(reasonsByTask.size).toBe(2);
    expect(reasonsByTask.get(retrying)).toBe('delivery_retrying');
    expect(reasonsByTask.get(transport)).toBe('injection_not_confirmed');
  });

  test('is idempotent: a second run leaves the same rows', async () => {
    const chatroomId = await createChatroom('mig-delivery-failures-idem');
    const failing = await seedTask(chatroomId, {
      deliveryFailure: { reason: 'assigned_elsewhere', occurredAt: 10 },
      createdAt: 10,
    });
    const clean = await seedTask(chatroomId, { createdAt: 11 });
    const taskIds = [failing, clean];

    await runMigration();
    const first = await readRows(taskIds);
    await runMigration();
    const second = await readRows(taskIds);

    expect(second).toHaveLength(1);
    expect(second.map((row) => row._id)).toEqual(first.map((row) => row._id));
    expect(second.map((row) => row.reason)).toEqual(['assigned_elsewhere']);
  });

  test('removes a stale row for a task without a failure', async () => {
    const chatroomId = await createChatroom('mig-delivery-failures-stale');
    const cleared = await seedTask(chatroomId, { createdAt: 20 });
    await t.run(async (ctx) => {
      await ctx.db.insert('chatroom_taskDeliveryFailures', {
        taskId: cleared,
        reason: 'no_agent_config',
      });
    });
    expect(await readRows([cleared])).toHaveLength(1);

    await runMigration();

    expect(await readRows([cleared])).toHaveLength(0);
  });
});
