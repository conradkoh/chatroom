/**
 * Machine action stream queries for the cursor-applied daemon sync.
 *
 * `getHead` reports the stream identity, the per-machine stream head, and the
 * acknowledged cursor. `listAfterSeq` returns every entry after the cursor in
 * `seq` order with the page's stream identity. `acknowledge` advances the
 * cursor monotonically for a matching identity and marks applied configuration
 * rows processed.
 */

import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { ensureWorkspaceAgentConfigInboxEvent } from '../../src/domain/usecase/agent/write-workspace-agent-config-inbox-event';
import { enqueueMachineCommand } from '../../src/domain/usecase/machine/enqueue-machine-command';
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

type TestSessionId = Awaited<ReturnType<typeof createTestSession>>['sessionId'];

async function getHead(sessionId: TestSessionId, machineId: string) {
  return await t.query(api.daemon.machineActionStream.getHead, { sessionId, machineId });
}

describe('machineActionStream queries', () => {
  test('getHead reports a null identity and zero positions before any write, and the last seq after writes', async () => {
    const { sessionId, chatroomId, machineId } = await seed('head');

    expect(await getHead(sessionId, machineId)).toEqual({
      streamId: null,
      seq: 0,
      acknowledgedSeq: 0,
    });

    await writeConfig(chatroomId, machineId, 'model-a');
    await writeConfig(chatroomId, machineId, 'model-b', '/repo/b');

    const head = await getHead(sessionId, machineId);
    expect(head.streamId).toEqual(expect.any(String));
    expect(head).toMatchObject({ seq: 2, acknowledgedSeq: 0 });
  });

  test('listAfterSeq returns entries in seq order across statuses with hasMore and the page identity', async () => {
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
    const head = await getHead(sessionId, machineId);
    // Acknowledging seq 2 makes the first two rows processed.
    await t.mutation(api.daemon.machineActionStream.acknowledge, {
      sessionId,
      machineId,
      streamId: head.streamId,
      appliedSeq: 2,
    });

    const afterZero = await t.query(api.daemon.machineActionStream.listAfterSeq, {
      sessionId,
      machineId,
      afterSeq: 0,
      limit: 50,
    });
    expect(afterZero.streamId).toBe(head.streamId);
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
    const head = await getHead(sessionId, machineId);
    await t.mutation(api.daemon.machineActionStream.acknowledge, {
      sessionId,
      machineId,
      streamId: head.streamId,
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
    const head = await getHead(sessionId, machineId);

    expect(
      await t.mutation(api.daemon.machineActionStream.acknowledge, {
        sessionId,
        machineId,
        streamId: head.streamId,
        appliedSeq: 2,
      })
    ).toEqual({ streamId: head.streamId, acknowledgedSeq: 2 });

    // A lower cursor never moves the acknowledged position back.
    expect(
      await t.mutation(api.daemon.machineActionStream.acknowledge, {
        sessionId,
        machineId,
        streamId: head.streamId,
        appliedSeq: 1,
      })
    ).toEqual({ streamId: head.streamId, acknowledgedSeq: 2 });

    expect(await getHead(sessionId, machineId)).toEqual({
      streamId: head.streamId,
      seq: 3,
      acknowledgedSeq: 2,
    });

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
        streamId: head.streamId,
        appliedSeq: 3,
      })
    ).toEqual({ streamId: head.streamId, acknowledgedSeq: 3 });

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
    const head = await getHead(sessionId, machineId);

    expect(
      await t.mutation(api.daemon.machineActionStream.acknowledge, {
        sessionId,
        machineId,
        streamId: head.streamId,
        appliedSeq: 99,
      })
    ).toEqual({ streamId: head.streamId, acknowledgedSeq: 2 });
    expect(
      await t.mutation(api.daemon.machineActionStream.acknowledge, {
        sessionId,
        machineId,
        streamId: head.streamId,
        appliedSeq: 1.5,
      })
    ).toEqual({ streamId: head.streamId, acknowledgedSeq: 2 });
    expect(await getHead(sessionId, machineId)).toEqual({
      streamId: head.streamId,
      seq: 2,
      acknowledgedSeq: 2,
    });
    const pending = await t.query(api.daemon.agentConfigInbox.listPending, {
      sessionId,
      machineId,
    });
    expect(pending).toEqual([]);
  });

  test('the head row _id is the stream identity on getHead and listAfterSeq, and a recreated head row changes it', async () => {
    const { sessionId, chatroomId, machineId } = await seed('identity');

    expect((await getHead(sessionId, machineId)).streamId).toBeNull();
    const emptyPage = await t.query(api.daemon.machineActionStream.listAfterSeq, {
      sessionId,
      machineId,
      afterSeq: 0,
      limit: 50,
    });
    expect(emptyPage.streamId).toBeNull();

    await writeConfig(chatroomId, machineId, 'model-a');
    const headIds = await t.run(async (ctx) => {
      const rows = await ctx.db.query('chatroom_machineActionSeqHeads').collect();
      return rows.map((row) => row._id);
    });
    const first = await getHead(sessionId, machineId);
    expect(first.streamId).toEqual(expect.any(String));
    expect(headIds).toContain(first.streamId);

    const page = await t.query(api.daemon.machineActionStream.listAfterSeq, {
      sessionId,
      machineId,
      afterSeq: 0,
      limit: 50,
    });
    expect(page.streamId).toBe(first.streamId);

    // Delete the head row (a Convex reset or restore): the next write recreates it.
    await t.run(async (ctx) => {
      const rows = await ctx.db.query('chatroom_machineActionSeqHeads').collect();
      for (const row of rows) await ctx.db.delete('chatroom_machineActionSeqHeads', row._id);
    });
    expect(await getHead(sessionId, machineId)).toEqual({
      streamId: null,
      seq: 0,
      acknowledgedSeq: 0,
    });

    await writeConfig(chatroomId, machineId, 'model-b', '/repo/b');
    const second = await getHead(sessionId, machineId);
    expect(second.streamId).toEqual(expect.any(String));
    expect(second.streamId).not.toBe(first.streamId);
    expect(second).toMatchObject({ seq: 1, acknowledgedSeq: 0 });
  });

  test('acknowledge with another stream identity returns the current identity and changes nothing', async () => {
    const { sessionId, chatroomId, machineId } = await seed('ack-mismatch');
    await writeConfig(chatroomId, machineId, 'model-a');
    await writeConfig(chatroomId, machineId, 'model-b', '/repo/b');
    const head = await getHead(sessionId, machineId);

    // A stale identity from an old stream incarnation changes nothing.
    expect(
      await t.mutation(api.daemon.machineActionStream.acknowledge, {
        sessionId,
        machineId,
        streamId: 'old-stream-id',
        appliedSeq: 2,
      })
    ).toEqual({ streamId: head.streamId, acknowledgedSeq: 0 });
    // A null identity against an existing head also changes nothing.
    expect(
      await t.mutation(api.daemon.machineActionStream.acknowledge, {
        sessionId,
        machineId,
        streamId: null,
        appliedSeq: 2,
      })
    ).toEqual({ streamId: head.streamId, acknowledgedSeq: 0 });

    expect(await getHead(sessionId, machineId)).toEqual({
      streamId: head.streamId,
      seq: 2,
      acknowledgedSeq: 0,
    });
    const pending = await t.query(api.daemon.agentConfigInbox.listPending, {
      sessionId,
      machineId,
    });
    expect(pending.map((row) => row.seq)).toEqual([1, 2]);

    // The bound identity still acknowledges normally.
    expect(
      await t.mutation(api.daemon.machineActionStream.acknowledge, {
        sessionId,
        machineId,
        streamId: head.streamId,
        appliedSeq: 2,
      })
    ).toEqual({ streamId: head.streamId, acknowledgedSeq: 2 });
  });

  test('listAfterSeq merges configuration and command entries in shared seq order', async () => {
    const { sessionId, chatroomId, machineId } = await seed('merge-kinds');
    await writeConfig(chatroomId, machineId, 'model-a');
    const startId = await t.run((ctx) =>
      enqueueMachineCommand(ctx, {
        machineId,
        command: {
          type: 'agent.requestStart',
          requestId: 'stream-merge-start',
          chatroomId,
          role: 'builder',
          agentHarness: 'opencode-sdk',
          model: 'model-a',
          workingDir: '/repo/a',
          reason: 'user.start',
          wantResume: false,
        },
      })
    );
    await writeConfig(chatroomId, machineId, 'model-b', '/repo/b');
    const stopId = await t.run((ctx) =>
      enqueueMachineCommand(ctx, { machineId, command: { type: 'agent.stop', chatroomId } })
    );

    const page = await t.query(api.daemon.machineActionStream.listAfterSeq, {
      sessionId,
      machineId,
      afterSeq: 0,
      limit: 50,
    });
    expect(
      page.entries.map((entry) => [
        entry.seq,
        entry.kind,
        entry.kind === 'agent_config' ? entry.event.model : entry.command.type,
      ])
    ).toEqual([
      [1, 'agent_config', 'model-a'],
      [2, 'agent_command', 'agent.requestStart'],
      [3, 'agent_config', 'model-b'],
      [4, 'agent_command', 'agent.stop'],
    ]);
    const [, startEntry, , stopEntry] = page.entries;
    if (startEntry?.kind !== 'agent_command') throw new Error('expected a start command entry');
    if (stopEntry?.kind !== 'agent_command') throw new Error('expected a stop command entry');
    expect(startEntry.commandId).toBe(startId);
    expect(stopEntry.commandId).toBe(stopId);

    // A page that spans both kinds stays in shared order.
    const firstPage = await t.query(api.daemon.machineActionStream.listAfterSeq, {
      sessionId,
      machineId,
      afterSeq: 0,
      limit: 2,
    });
    expect(firstPage.entries.map((entry) => entry.seq)).toEqual([1, 2]);
    expect(firstPage.hasMore).toBe(true);
    const secondPage = await t.query(api.daemon.machineActionStream.listAfterSeq, {
      sessionId,
      machineId,
      afterSeq: 2,
      limit: 2,
    });
    expect(secondPage.entries.map((entry) => entry.seq)).toEqual([3, 4]);
    expect(secondPage.hasMore).toBe(false);
  });

  test('acknowledge deletes ordinary numbered command rows and retains a marked stop row', async () => {
    const { sessionId, chatroomId, machineId } = await seed('ack-commands');
    const startId = await t.run((ctx) =>
      enqueueMachineCommand(ctx, {
        machineId,
        command: {
          type: 'agent.requestStart',
          requestId: 'stream-ack-start',
          chatroomId,
          role: 'builder',
          agentHarness: 'opencode-sdk',
          model: 'model-a',
          workingDir: '/repo/a',
          reason: 'user.start',
          wantResume: false,
        },
      })
    );
    const ordinaryStopId = await t.run((ctx) =>
      enqueueMachineCommand(ctx, { machineId, command: { type: 'agent.stop', chatroomId } })
    );
    const markedStopId = await t.run((ctx) =>
      enqueueMachineCommand(ctx, {
        machineId,
        teamSwitchChatroomId: chatroomId,
        command: { type: 'agent.stop', chatroomId },
      })
    );
    // A legacy unnumbered row stays outside the stream and is never pruned.
    const legacyId = await t.run((ctx) =>
      ctx.db.insert('chatroom_machineCommandInbox', {
        machineId,
        command: { type: 'daemon.ping' },
        createdAt: 1,
        deadline: Number.MAX_SAFE_INTEGER,
        attemptCount: 0,
        status: 'pending',
      })
    );
    const head = await getHead(sessionId, machineId);
    expect(head).toMatchObject({ seq: 3, acknowledgedSeq: 0 });

    expect(
      await t.mutation(api.daemon.machineActionStream.acknowledge, {
        sessionId,
        machineId,
        streamId: head.streamId,
        appliedSeq: 2,
      })
    ).toEqual({ streamId: head.streamId, acknowledgedSeq: 2 });
    expect(await t.run((ctx) => ctx.db.get(startId))).toBeNull();
    expect(await t.run((ctx) => ctx.db.get(ordinaryStopId))).toBeNull();
    expect(await t.run((ctx) => ctx.db.get(markedStopId))).not.toBeNull();
    expect(await t.run((ctx) => ctx.db.get(legacyId))).not.toBeNull();

    // Acknowledging past the marked stop still retains its barrier row.
    await t.mutation(api.daemon.machineActionStream.acknowledge, {
      sessionId,
      machineId,
      streamId: head.streamId,
      appliedSeq: 3,
    });
    expect(await t.run((ctx) => ctx.db.get(markedStopId))).not.toBeNull();
    expect(await t.run((ctx) => ctx.db.get(legacyId))).not.toBeNull();
  });

  test('acknowledge prunes numbered commands within the budget despite 500 legacy rows', async () => {
    const { sessionId, chatroomId, machineId } = await seed('ack-budget');
    // Undefined `seq` sorts before every number in the index, so this legacy
    // block would fill the bounded scan if the scan had no positive lower bound.
    await t.run(async (ctx) => {
      for (let i = 0; i < 500; i++) {
        await ctx.db.insert('chatroom_machineCommandInbox', {
          machineId,
          command: { type: 'daemon.ping' },
          createdAt: i + 1,
          deadline: Number.MAX_SAFE_INTEGER,
          attemptCount: 0,
          status: 'pending',
        });
      }
    });
    const startId = await t.run((ctx) =>
      enqueueMachineCommand(ctx, {
        machineId,
        command: {
          type: 'agent.requestStart',
          requestId: 'stream-budget-start',
          chatroomId,
          role: 'builder',
          agentHarness: 'opencode-sdk',
          model: 'model-a',
          workingDir: '/repo/a',
          reason: 'user.start',
          wantResume: false,
        },
      })
    );
    const head = await getHead(sessionId, machineId);
    expect(head.seq).toBe(1);

    await t.mutation(api.daemon.machineActionStream.acknowledge, {
      sessionId,
      machineId,
      streamId: head.streamId,
      appliedSeq: 1,
    });

    expect(await t.run((ctx) => ctx.db.get(startId))).toBeNull();
  });

  test('two machines have different stream identities', async () => {
    const first = await seed('machine-a');
    const second = await seed('machine-b');
    await writeConfig(first.chatroomId, first.machineId, 'model-a');
    await writeConfig(second.chatroomId, second.machineId, 'model-b');

    const firstHead = await getHead(first.sessionId, first.machineId);
    const secondHead = await getHead(second.sessionId, second.machineId);

    expect(firstHead.streamId).toEqual(expect.any(String));
    expect(secondHead.streamId).toEqual(expect.any(String));
    expect(firstHead.streamId).not.toBe(secondHead.streamId);

    // Another machine's identity never acknowledges this machine's cursor.
    expect(
      await t.mutation(api.daemon.machineActionStream.acknowledge, {
        sessionId: first.sessionId,
        machineId: first.machineId,
        streamId: secondHead.streamId,
        appliedSeq: 1,
      })
    ).toEqual({ streamId: firstHead.streamId, acknowledgedSeq: 0 });
  });
});
