/**
 * Machine action stream queries for the cursor-applied daemon sync.
 *
 * `getHead` reports the per-machine stream head and acknowledged cursor.
 * `listAfterSeq` returns every entry after the cursor in `seq` order,
 * regardless of status. `acknowledge` advances the cursor monotonically and
 * marks applied configuration rows processed.
 */

import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { ensureWorkspaceAgentConfigInboxEvent } from '../../src/domain/usecase/agent/write-workspace-agent-config-inbox-event';
import { t } from '../../test.setup';
import {
  createDuoTeamChatroom,
  createTestSession,
  registerMachineWithDaemon,
} from '../helpers/integration';

async function seed(id: string): Promise<{
  sessionId: Awaited<ReturnType<typeof createTestSession>>['sessionId'];
  chatroomId: Id<'chatroom_rooms'>;
  machineId: string;
}> {
  const { sessionId } = await createTestSession(`machine-action-stream-${id}`);
  const chatroomId = await createDuoTeamChatroom(sessionId);
  const machineId = `machine-action-stream-${id}-machine`;
  await registerMachineWithDaemon(sessionId, machineId);
  return { sessionId, chatroomId, machineId };
}

async function writeConfig(
  chatroomId: Id<'chatroom_rooms'>,
  machineId: string,
  model: string,
  workingDir = '/repo/a'
): Promise<void> {
  await t.run((ctx) =>
    ensureWorkspaceAgentConfigInboxEvent(ctx, {
      machineId,
      chatroomId,
      role: 'builder',
      agentHarness: 'opencode-sdk',
      model,
      workingDir,
    })
  );
}

describe('machineActionStream queries', () => {
  test('getHead reports zero before any write and the last seq after writes', async () => {
    const { sessionId, chatroomId, machineId } = await seed('head');

    expect(await t.query(api.daemon.machineActionStream.getHead, { sessionId, machineId })).toEqual(
      { seq: 0, acknowledgedSeq: 0 }
    );

    await writeConfig(chatroomId, machineId, 'model-a');
    await writeConfig(chatroomId, machineId, 'model-b', '/repo/b');

    expect(await t.query(api.daemon.machineActionStream.getHead, { sessionId, machineId })).toEqual(
      { seq: 2, acknowledgedSeq: 0 }
    );
  });

  test('listAfterSeq returns entries in seq order across statuses with hasMore', async () => {
    const { sessionId, chatroomId, machineId } = await seed('after-seq');

    await writeConfig(chatroomId, machineId, 'model-a');
    await writeConfig(chatroomId, machineId, 'model-b', '/repo/b');
    await writeConfig(chatroomId, machineId, 'model-c');
    // A legacy row written before `seq` existed has no stream position.
    await t.run((ctx) =>
      ctx.db.insert('chatroomWorkspaceAgentConfigInbox', {
        machineId,
        chatroomId,
        role: 'builder',
        agentType: 'remote',
        agentHarness: 'opencode-sdk',
        model: 'legacy-model',
        workingDir: '/repo/a',
        status: 'pending',
        createdAt: 1,
      })
    );
    // Acknowledging seq 2 makes the first two rows processed.
    await t.mutation(api.daemon.machineActionStream.acknowledge, {
      sessionId,
      machineId,
      appliedSeq: 2,
    });

    const afterZero = await t.query(api.daemon.machineActionStream.listAfterSeq, {
      sessionId,
      machineId,
      afterSeq: 0,
      limit: 50,
    });
    expect(
      afterZero.entries.map((entry) => [
        entry.seq,
        entry.kind,
        entry.event.model,
        entry.event.status,
      ])
    ).toEqual([
      [1, 'agent_config', 'model-a', 'processed'],
      [2, 'agent_config', 'model-b', 'processed'],
      [3, 'agent_config', 'model-c', 'pending'],
    ]);
    expect(afterZero.hasMore).toBe(false);

    const afterTwo = await t.query(api.daemon.machineActionStream.listAfterSeq, {
      sessionId,
      machineId,
      afterSeq: 2,
      limit: 50,
    });
    expect(afterTwo.entries.map((entry) => entry.seq)).toEqual([3]);

    const firstPage = await t.query(api.daemon.machineActionStream.listAfterSeq, {
      sessionId,
      machineId,
      afterSeq: 0,
      limit: 2,
    });
    expect(firstPage.entries.map((entry) => entry.seq)).toEqual([1, 2]);
    expect(firstPage.hasMore).toBe(true);
  });

  test('listPending returns pending entries in seq order, with pre-seq rows still visible', async () => {
    const { sessionId, chatroomId, machineId } = await seed('pending-order');

    // A legacy row written before `seq` existed has no stream position.
    await t.run((ctx) =>
      ctx.db.insert('chatroomWorkspaceAgentConfigInbox', {
        machineId,
        chatroomId,
        role: 'builder',
        agentType: 'remote',
        agentHarness: 'opencode-sdk',
        model: 'legacy-model',
        workingDir: '/repo/legacy',
        status: 'pending',
        createdAt: 1,
      })
    );
    await writeConfig(chatroomId, machineId, 'model-a');
    await writeConfig(chatroomId, machineId, 'model-b', '/repo/b');
    await t.mutation(api.daemon.machineActionStream.acknowledge, {
      sessionId,
      machineId,
      appliedSeq: 1,
    });

    const pending = await t.query(api.daemon.agentConfigInbox.listPending, {
      sessionId,
      machineId,
    });
    // Undefined `seq` sorts before every number in the index, so the legacy
    // row stays in the pending list ahead of the numbered stream rows.
    expect(pending.map((row) => [row.seq, row.model])).toEqual([
      [undefined, 'legacy-model'],
      [2, 'model-b'],
    ]);
  });

  test('acknowledge marks numbered pending rows at or below the cursor and is idempotent and monotonic', async () => {
    const { sessionId, chatroomId, machineId } = await seed('ack');
    // A legacy pending row sits in the same index with an undefined `seq`,
    // which an `lte` bound alone would also match.
    const legacyId = await t.run((ctx) =>
      ctx.db.insert('chatroomWorkspaceAgentConfigInbox', {
        machineId,
        chatroomId,
        role: 'builder',
        agentType: 'remote',
        agentHarness: 'opencode-sdk',
        model: 'legacy-model',
        workingDir: '/repo/legacy',
        status: 'pending',
        createdAt: 1,
      })
    );
    await writeConfig(chatroomId, machineId, 'model-a');
    await writeConfig(chatroomId, machineId, 'model-b', '/repo/b');
    await writeConfig(chatroomId, machineId, 'model-c', '/repo/c');

    expect(
      await t.mutation(api.daemon.machineActionStream.acknowledge, {
        sessionId,
        machineId,
        appliedSeq: 2,
      })
    ).toEqual({ acknowledgedSeq: 2 });

    // A lower cursor never moves the acknowledged position back.
    expect(
      await t.mutation(api.daemon.machineActionStream.acknowledge, {
        sessionId,
        machineId,
        appliedSeq: 1,
      })
    ).toEqual({ acknowledgedSeq: 2 });

    expect(await t.query(api.daemon.machineActionStream.getHead, { sessionId, machineId })).toEqual(
      { seq: 3, acknowledgedSeq: 2 }
    );

    const legacy = await t.run((ctx) => ctx.db.get('chatroomWorkspaceAgentConfigInbox', legacyId));
    expect(legacy?.status).toBe('pending');

    const remaining = await t.query(api.daemon.agentConfigInbox.listPending, {
      sessionId,
      machineId,
    });
    expect(remaining.map((row) => row.seq)).toEqual([undefined, 3]);

    expect(
      await t.mutation(api.daemon.machineActionStream.acknowledge, {
        sessionId,
        machineId,
        appliedSeq: 3,
      })
    ).toEqual({ acknowledgedSeq: 3 });

    const drained = await t.query(api.daemon.agentConfigInbox.listPending, {
      sessionId,
      machineId,
    });
    expect(drained.map((row) => row.seq)).toEqual([undefined]);
  });

  test('listAfterSeq clamps a zero or NaN page limit to one entry and starts at zero for a NaN cursor', async () => {
    const { sessionId, chatroomId, machineId } = await seed('limit-bounds');
    await writeConfig(chatroomId, machineId, 'model-a');
    await writeConfig(chatroomId, machineId, 'model-b', '/repo/b');

    const zeroLimit = await t.query(api.daemon.machineActionStream.listAfterSeq, {
      sessionId,
      machineId,
      afterSeq: 0,
      limit: 0,
    });
    expect(zeroLimit.entries.map((entry) => entry.seq)).toEqual([1]);
    expect(zeroLimit.hasMore).toBe(true);

    const nanLimit = await t.query(api.daemon.machineActionStream.listAfterSeq, {
      sessionId,
      machineId,
      afterSeq: 0,
      limit: Number.NaN,
    });
    expect(nanLimit.entries.map((entry) => entry.seq)).toEqual([1]);
    expect(nanLimit.hasMore).toBe(true);

    const nanCursor = await t.query(api.daemon.machineActionStream.listAfterSeq, {
      sessionId,
      machineId,
      afterSeq: Number.NaN,
      limit: 5,
    });
    expect(nanCursor.entries.map((entry) => entry.seq)).toEqual([1, 2]);
    expect(nanCursor.hasMore).toBe(false);
  });

  test('acknowledge never moves past the allocated head or accepts a fractional position', async () => {
    const { sessionId, chatroomId, machineId } = await seed('ack-bounds');
    await writeConfig(chatroomId, machineId, 'model-a');
    await writeConfig(chatroomId, machineId, 'model-b', '/repo/b');

    expect(
      await t.mutation(api.daemon.machineActionStream.acknowledge, {
        sessionId,
        machineId,
        appliedSeq: 99,
      })
    ).toEqual({ acknowledgedSeq: 2 });
    expect(
      await t.mutation(api.daemon.machineActionStream.acknowledge, {
        sessionId,
        machineId,
        appliedSeq: 1.5,
      })
    ).toEqual({ acknowledgedSeq: 2 });
    expect(await t.query(api.daemon.machineActionStream.getHead, { sessionId, machineId })).toEqual(
      { seq: 2, acknowledgedSeq: 2 }
    );
    const pending = await t.query(api.daemon.agentConfigInbox.listPending, {
      sessionId,
      machineId,
    });
    expect(pending).toEqual([]);
  });
});
