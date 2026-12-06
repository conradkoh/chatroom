import { describe, expect, test } from 'vitest';

import { t } from '../test.setup';
import { internal } from './_generated/api';

async function runMigration() {
  return t.mutation(internal.migrations.migrateMachineAvailableModelsToHarnessRows, {
    cursor: null,
    batchSize: 5,
    reset: true,
  });
}

async function rows(machineId: string) {
  return t.run(async (ctx) => ({
    old: await ctx.db
      .query('chatroom_machineAvailableModels')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .collect(),
    next: await ctx.db
      .query('chatroom_machineHarnessModels')
      .withIndex('by_machine_harness', (q) => q.eq('machineId', machineId))
      .collect(),
  }));
}

describe('migration: migrateMachineAvailableModelsToHarnessRows', () => {
  test('splits all harness lists and deletes the old row', async () => {
    const machineId = 'mhm-split';
    await t.run((ctx) =>
      ctx.db.insert('chatroom_machineAvailableModels', {
        machineId,
        availableModels: { 'opencode-sdk': ['a', 'b'], 'pi-sdk': ['c'], 'codex-sdk': [] },
        updatedAt: 123,
      })
    );

    await runMigration();

    const result = await rows(machineId);
    expect(result.old).toHaveLength(0);
    expect(Object.fromEntries(result.next.map((row) => [row.agentHarness, row.models]))).toEqual({
      'opencode-sdk': ['a', 'b'],
      'pi-sdk': ['c'],
      'codex-sdk': [],
    });
    expect(result.next.every((row) => row.updatedAt === 123)).toBe(true);
  });

  test('existing per-harness rows win and old row is deleted', async () => {
    const machineId = 'mhm-new-wins';
    await t.run(async (ctx) => {
      await ctx.db.insert('chatroom_machineHarnessModels', {
        machineId,
        agentHarness: 'pi-sdk',
        models: ['fresh'],
        updatedAt: 456,
      });
      await ctx.db.insert('chatroom_machineAvailableModels', {
        machineId,
        availableModels: { 'pi-sdk': ['old'], 'opencode-sdk': ['old-too'] },
        updatedAt: 123,
      });
    });

    await runMigration();

    const result = await rows(machineId);
    expect(result.old).toHaveLength(0);
    expect(result.next.map(({ agentHarness, models }) => [agentHarness, models])).toEqual([
      ['pi-sdk', ['fresh']],
    ]);
  });

  test('rerunning leaves the same row ids', async () => {
    const machineId = 'mhm-idempotent';
    await t.run((ctx) =>
      ctx.db.insert('chatroom_machineAvailableModels', {
        machineId,
        availableModels: { 'pi-sdk': ['x'] },
        updatedAt: 123,
      })
    );
    await runMigration();
    const before = await rows(machineId);
    await runMigration();
    expect((await rows(machineId)).next.map((row) => row._id)).toEqual(
      before.next.map((row) => row._id)
    );
  });

  test('deletes an empty old catalogue without inserting rows', async () => {
    const machineId = 'mhm-empty';
    await t.run((ctx) =>
      ctx.db.insert('chatroom_machineAvailableModels', {
        machineId,
        availableModels: {},
        updatedAt: 123,
      })
    );
    await runMigration();
    expect(await rows(machineId)).toMatchObject({ old: [], next: [] });
  });

  test('keeps rows from two machines separate in one batch', async () => {
    await t.run(async (ctx) => {
      await ctx.db.insert('chatroom_machineAvailableModels', {
        machineId: 'mhm-a',
        availableModels: { 'pi-sdk': ['a'] },
        updatedAt: 1,
      });
      await ctx.db.insert('chatroom_machineAvailableModels', {
        machineId: 'mhm-b',
        availableModels: { 'pi-sdk': ['b'] },
        updatedAt: 2,
      });
    });
    await runMigration();
    expect((await rows('mhm-a')).next.map((row) => row.models)).toEqual([['a']]);
    expect((await rows('mhm-b')).next.map((row) => row.models)).toEqual([['b']]);
  });
});
