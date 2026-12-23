/**
 * Ordinary `agent.stop` completion reconciles from its fact, not the command
 * row.
 *
 * The stream cursor acknowledgement deletes an ordinary numbered stop row
 * before the daemon's `chatroom_shutdown_complete` fact arrives. A fact that
 * carries `stoppedTargets` reconciles those target rows without the row; a
 * stale fact is rejected by the recorded causal order.
 */

import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import { enqueueMachineCommand } from '../../src/domain/usecase/machine/enqueue-machine-command';
import { t } from '../../test.setup';
import {
  createDuoTeamChatroom,
  createTestSession,
  registerMachineWithDaemon,
} from '../helpers/integration';

async function seed(id: string) {
  const { sessionId } = await createTestSession(`ordinary-stop-${id}`);
  const chatroomId = await createDuoTeamChatroom(sessionId);
  const machineId = `ordinary-stop-${id}-machine`;
  await registerMachineWithDaemon(sessionId, machineId);
  const builderRow = await t.run((ctx) =>
    ctx.db.insert('chatroom_agentRoleStatusReadModel', {
      chatroomId,
      role: 'builder',
      roleKind: 'persistent',
      status: 'working',
      machineId,
      workingDir: '/repo/stop',
      observedPid: 4242,
      projectedAt: Date.now(),
    })
  );
  const commandId = await t.run((ctx) =>
    enqueueMachineCommand(ctx, {
      machineId,
      command: { type: 'agent.stop', chatroomId, workingDir: '/repo/stop' },
    })
  );
  return { sessionId, chatroomId, machineId, builderRow, commandId };
}

async function acknowledgeAll(
  sessionId: Awaited<ReturnType<typeof createTestSession>>['sessionId'],
  machineId: string
) {
  const head = await t.query(api.daemon.machineActionStream.getHead, { sessionId, machineId });
  await t.mutation(api.daemon.machineActionStream.acknowledge, {
    sessionId,
    machineId,
    streamId: head.streamId,
    appliedSeq: head.seq,
  });
}

describe('ordinary stop completion from the fact', () => {
  test('reconciles the reported targets after the cursor deleted the command row', async () => {
    const { sessionId, chatroomId, machineId, builderRow, commandId } = await seed('deleted');
    await acknowledgeAll(sessionId, machineId);
    // The acknowledgement deletes the ordinary numbered stop row.
    expect(await t.run((ctx) => ctx.db.get('chatroom_machineCommandInbox', commandId))).toBeNull();

    const completed = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId,
      machineId,
      outboxOrder: { journalId: 'journal-stop', sequence: 1 },
      fact: {
        kind: 'chatroom_shutdown_complete',
        chatroomId,
        commandId,
        stoppedTargets: [{ role: 'builder', workingDir: '/repo/stop' }],
        revisionKey: 'shutdown:ordinary',
        emittedAt: 500,
      },
    });

    expect(completed.success).toBe(true);
    expect(completed.skipped).toBeFalsy();
    expect(completed.reconciledRoleCount).toBe(1);
    const row = await t.run((ctx) => ctx.db.get('chatroom_agentRoleStatusReadModel', builderRow));
    expect(row?.status).toBe('offline');
    expect(row?.observedPid).toBeUndefined();
  });

  test('rejects a stale completion by causal order and leaves the target row unchanged', async () => {
    const { sessionId, chatroomId, machineId, builderRow, commandId } = await seed('stale');
    await acknowledgeAll(sessionId, machineId);
    await t.run((ctx) =>
      ctx.db.patch('chatroom_agentRoleStatusReadModel', builderRow, {
        lastLifecycleOrder: { journalId: 'journal-stop', sequence: 5 },
      })
    );

    const stale = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId,
      machineId,
      outboxOrder: { journalId: 'journal-stop', sequence: 4 },
      fact: {
        kind: 'chatroom_shutdown_complete',
        chatroomId,
        commandId,
        stoppedTargets: [{ role: 'builder', workingDir: '/repo/stop' }],
        revisionKey: 'shutdown:stale',
        emittedAt: 900,
      },
    });

    expect(stale.success).toBe(true);
    expect(stale.reconciledRoleCount).toBe(0);
    const unchanged = await t.run((ctx) =>
      ctx.db.get('chatroom_agentRoleStatusReadModel', builderRow)
    );
    expect(unchanged?.status).toBe('working');
    expect(unchanged?.observedPid).toBe(4242);
  });

  test('keeps a stream-numbered command row for the cursor acknowledgement', async () => {
    const { sessionId, chatroomId, machineId, builderRow, commandId } = await seed('numbered');
    // The fact arrives before the cursor acknowledgement.
    const completed = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId,
      machineId,
      outboxOrder: { journalId: 'journal-stop', sequence: 1 },
      fact: {
        kind: 'chatroom_shutdown_complete',
        chatroomId,
        commandId,
        stoppedTargets: [{ role: 'builder', workingDir: '/repo/stop' }],
        revisionKey: 'shutdown:numbered',
        emittedAt: 500,
      },
    });

    expect(completed).toMatchObject({ success: true, reconciledRoleCount: 1 });
    expect(
      await t.run((ctx) => ctx.db.get('chatroom_machineCommandInbox', commandId))
    ).not.toBeNull();
    const row = await t.run((ctx) => ctx.db.get('chatroom_agentRoleStatusReadModel', builderRow));
    expect(row?.status).toBe('offline');
    expect(row?.observedPid).toBeUndefined();

    await acknowledgeAll(sessionId, machineId);
    expect(await t.run((ctx) => ctx.db.get('chatroom_machineCommandInbox', commandId))).toBeNull();
  });

  test('deletes an unnumbered legacy stop command row after reconciling', async () => {
    const { sessionId, chatroomId, machineId, builderRow } = await seed('unnumbered');
    const legacyCommandId = await t.run((ctx) =>
      ctx.db.insert('chatroom_machineCommandInbox', {
        machineId,
        command: { type: 'agent.stop', chatroomId, workingDir: '/repo/stop' },
        createdAt: 1,
        deadline: Date.now() + 60_000,
        attemptCount: 1,
        status: 'processing',
        claimedBySessionId: sessionId,
        leaseExpiresAt: Date.now() + 60_000,
      })
    );

    const completed = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId,
      machineId,
      outboxOrder: { journalId: 'journal-stop', sequence: 1 },
      fact: {
        kind: 'chatroom_shutdown_complete',
        chatroomId,
        commandId: legacyCommandId,
        stoppedTargets: [{ role: 'builder', workingDir: '/repo/stop' }],
        revisionKey: 'shutdown:unnumbered',
        emittedAt: 500,
      },
    });

    expect(completed).toMatchObject({ success: true, reconciledRoleCount: 1 });
    expect(
      await t.run((ctx) => ctx.db.get('chatroom_machineCommandInbox', legacyCommandId))
    ).toBeNull();
    const row = await t.run((ctx) => ctx.db.get('chatroom_agentRoleStatusReadModel', builderRow));
    expect(row?.status).toBe('offline');
  });

  test('rejects a completion that names another room stop row and deletes nothing', async () => {
    const { sessionId, chatroomId, machineId, builderRow } = await seed('mismatch');
    const otherChatroomId = await createDuoTeamChatroom(sessionId);
    const otherCommandId = await t.run((ctx) =>
      enqueueMachineCommand(ctx, {
        machineId,
        command: { type: 'agent.stop', chatroomId: otherChatroomId },
      })
    );

    const completed = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId,
      machineId,
      outboxOrder: { journalId: 'journal-stop', sequence: 1 },
      fact: {
        kind: 'chatroom_shutdown_complete',
        chatroomId,
        commandId: otherCommandId,
        stoppedTargets: [{ role: 'builder', workingDir: '/repo/stop' }],
        revisionKey: 'shutdown:mismatch',
        emittedAt: 500,
      },
    });

    expect(completed).toMatchObject({
      success: true,
      skipped: true,
      rejectionReason: 'command_mismatch',
    });
    expect(
      await t.run((ctx) => ctx.db.get('chatroom_machineCommandInbox', otherCommandId))
    ).not.toBeNull();
    const row = await t.run((ctx) => ctx.db.get('chatroom_agentRoleStatusReadModel', builderRow));
    expect(row?.status).toBe('working');
    expect(row?.observedPid).toBe(4242);
  });

  test('a legacy completion without targets keeps the command-row lookup', async () => {
    const { sessionId, chatroomId, machineId, builderRow, commandId } = await seed('legacy');
    await acknowledgeAll(sessionId, machineId);

    const legacy = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId,
      machineId,
      outboxOrder: { journalId: 'journal-stop', sequence: 1 },
      fact: {
        kind: 'chatroom_shutdown_complete',
        chatroomId,
        commandId,
        revisionKey: 'shutdown:legacy',
        emittedAt: 500,
      },
    });

    expect(legacy.skipped).toBe(true);
    expect(legacy.rejectionReason).toBe('command_not_found');
    const row = await t.run((ctx) => ctx.db.get('chatroom_agentRoleStatusReadModel', builderRow));
    expect(row?.status).toBe('working');
  });
});
