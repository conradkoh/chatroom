/**
 * Migration: task projection order retirement (Phase 1)
 *
 * Phase 1 keeps `chatroom_tasks.projectionOrder` accepted as an optional schema
 * member while `unsetTaskProjectionOrder` clears stored values. The spec runs on
 * the real schema from `../test.setup`, so the insert also proves that Phase 1
 * accepts the stored shape.
 */

import { beforeAll, describe, expect, test } from 'vitest';

import { t } from '../test.setup';
import { internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { createTestSession } from '../tests/helpers/machine-credentials';

let ownerId: Id<'users'>;

beforeAll(async () => {
  const { userId } = await createTestSession('migration-task-projection-order');
  ownerId = userId;
});

describe('migration: unsetTaskProjectionOrder', () => {
  test('unsets projectionOrder and keeps the task row', async () => {
    const chatroomId = await t.run((ctx) =>
      ctx.db.insert('chatroom_rooms', {
        status: 'active',
        ownerId,
        name: 'projection-order-room',
      })
    );
    const taskId = await t.run((ctx) =>
      ctx.db.insert('chatroom_tasks', {
        chatroomId,
        createdBy: 'coordinator',
        content: 'stored task from an older release',
        status: 'completed',
        assignedTo: 'coordinator',
        queuePosition: 22,
        createdAt: 1798081276237,
        updatedAt: 1798081381567,
        completedAt: 1798081381567,
        projectionOrder: {
          journalId: 'b018f26f-3201-485c-bce8-d75ee8b43326',
          sequence: 279,
        },
      })
    );

    await t.mutation(internal.migrations.unsetTaskProjectionOrder, {
      cursor: null,
      batchSize: 100,
      reset: true,
    });

    const after = await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId));
    expect(after).not.toBeNull();
    expect(after).not.toHaveProperty('projectionOrder');
    expect(after).toMatchObject({ chatroomId, status: 'completed', queuePosition: 22 });

    await t.mutation(internal.migrations.unsetTaskProjectionOrder, {
      cursor: null,
      batchSize: 100,
      reset: true,
    });
    expect(await t.run((ctx) => ctx.db.get('chatroom_tasks', taskId))).toEqual(after);
  });
});
