/**
 * Configuration inbox daemon queries for the cursor-applied stream.
 *
 * `getHead` reports the per-machine stream head. `listAfterSeq` returns every
 * entry after the cursor in `seq` order, regardless of status. `acknowledgeApplied`
 * marks every pending entry at or below the applied cursor processed.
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
  const { sessionId } = await createTestSession(`config-inbox-seq-${id}`);
  const chatroomId = await createDuoTeamChatroom(sessionId);
  const machineId = `config-inbox-seq-${id}-machine`;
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

describe('agentConfigInbox cursor queries', () => {
  test('getHead reports zero before any write and the last seq after writes', async () => {
    const { sessionId, chatroomId, machineId } = await seed('head');

    expect(await t.query(api.daemon.agentConfigInbox.getHead, { sessionId, machineId })).toBe(0);

    await writeConfig(chatroomId, machineId, 'model-a');
    await writeConfig(chatroomId, machineId, 'model-b', '/repo/b');

    expect(await t.query(api.daemon.agentConfigInbox.getHead, { sessionId, machineId })).toBe(2);
  });

  test('listAfterSeq returns entries after the cursor in seq order across statuses', async () => {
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
    await t.mutation(api.daemon.agentConfigInbox.acknowledgeApplied, {
      sessionId,
      machineId,
      appliedSeq: 2,
    });

    const afterZero = await t.query(api.daemon.agentConfigInbox.listAfterSeq, {
      sessionId,
      machineId,
      afterSeq: 0,
    });
    expect(afterZero.map((row) => [row.seq, row.model, row.status])).toEqual([
      [1, 'model-a', 'processed'],
      [2, 'model-b', 'processed'],
      [3, 'model-c', 'pending'],
    ]);

    const afterTwo = await t.query(api.daemon.agentConfigInbox.listAfterSeq, {
      sessionId,
      machineId,
      afterSeq: 2,
    });
    expect(afterTwo.map((row) => row.seq)).toEqual([3]);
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
    await t.mutation(api.daemon.agentConfigInbox.acknowledgeApplied, {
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

  test('acknowledgeApplied marks numbered pending rows at or below the cursor and is idempotent', async () => {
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

    const first = await t.mutation(api.daemon.agentConfigInbox.acknowledgeApplied, {
      sessionId,
      machineId,
      appliedSeq: 2,
    });
    expect(first).toEqual({ processed: 2 });

    const second = await t.mutation(api.daemon.agentConfigInbox.acknowledgeApplied, {
      sessionId,
      machineId,
      appliedSeq: 2,
    });
    expect(second).toEqual({ processed: 0 });

    const legacy = await t.run((ctx) => ctx.db.get('chatroomWorkspaceAgentConfigInbox', legacyId));
    expect(legacy?.status).toBe('pending');

    const remaining = await t.query(api.daemon.agentConfigInbox.listPending, {
      sessionId,
      machineId,
    });
    expect(remaining.map((row) => row.seq)).toEqual([undefined, 3]);
  });
});
