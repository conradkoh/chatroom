import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { bumpMachineActionSeqHead } from './bump-machine-action-seq-head';
import { api } from '../../../../convex/_generated/api';
import { t } from '../../../../test.setup';

describe('bumpMachineActionSeqHead', () => {
  test('starts at seq one and increments the machine head', async () => {
    const sessionId = 'action-seq-head-bump' as SessionId;
    await t.mutation(api.auth.loginAnon, { sessionId });

    const machineId = 'machine-action-seq-head-bump';
    const seqs = await t.run(async (ctx) => [
      await bumpMachineActionSeqHead(ctx, machineId),
      await bumpMachineActionSeqHead(ctx, machineId),
    ]);

    expect(seqs).toEqual([1, 2]);

    const head = await t.run((ctx) =>
      ctx.db
        .query('chatroom_machineActionSeqHeads')
        .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
        .first()
    );
    expect(head).toMatchObject({ machineId, seq: 2 });
  });

  test('keeps one independent head per machine', async () => {
    const sessionId = 'action-seq-head-machines' as SessionId;
    await t.mutation(api.auth.loginAnon, { sessionId });

    const seqs = await t.run(async (ctx) => [
      await bumpMachineActionSeqHead(ctx, 'machine-action-seq-a'),
      await bumpMachineActionSeqHead(ctx, 'machine-action-seq-b'),
      await bumpMachineActionSeqHead(ctx, 'machine-action-seq-a'),
    ]);

    expect(seqs).toEqual([1, 1, 2]);
  });
});
