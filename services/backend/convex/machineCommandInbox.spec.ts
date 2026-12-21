/** Machine command inbox integration coverage. */
import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { MACHINE_COMMAND_CLAIM_BATCH_MAX } from '../config/reliability';
import { enqueueMachineCommand } from '../src/domain/usecase/machine/enqueue-machine-command';
import { t } from '../test.setup';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';

let machineId = 'inbox-test-machine';
let n = 0;
async function owner() {
  const sessionId = 'inbox-session-owner' as SessionId;
  machineId = `inbox-test-machine-${++n}`;
  await t.mutation(api.auth.loginAnon, { sessionId });
  await t.mutation(api.machines.register, {
    sessionId,
    machineId,
    hostname: 'test',
    os: 'linux',
    availableHarnesses: ['opencode-sdk'],
  });
  return sessionId;
}
async function put(now = Date.now()) {
  return t.run((ctx) =>
    enqueueMachineCommand(ctx, { machineId, now, command: { type: 'daemon.ping' } })
  );
}

async function putStop(sessionId: SessionId, now = Date.now()) {
  const chatroomId = await newRoom(sessionId);
  const id = await t.run((ctx) =>
    enqueueMachineCommand(ctx, { machineId, now, command: { type: 'agent.stop', chatroomId } })
  );
  return { id, chatroomId };
}

async function newRoom(sessionId: SessionId) {
  return await t.mutation(api.chatrooms.create, { sessionId, teamStructureId: 'duo@1' });
}

/** Every inbox row for the current test machine, regardless of status. */
async function rowsForMachine() {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_machine_status_team_switch', (q) => q.eq('machineId', machineId))
      .collect()
  );
}

/** Remove setup-induced rows so a post-setup assertion isolates the call under test. */
async function clearRowsForMachine() {
  await t.run(async (ctx) => {
    const rows = await ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_machine_status_team_switch', (q) => q.eq('machineId', machineId))
      .collect();
    for (const row of rows) await ctx.db.delete(row._id);
  });
}

async function putMarked(
  sessionId: SessionId,
  now = Date.now()
): Promise<{ id: Id<'chatroom_machineCommandInbox'>; chatroomId: Id<'chatroom_rooms'> }> {
  const chatroomId = await newRoom(sessionId);
  const id = await t.run((ctx) =>
    enqueueMachineCommand(ctx, {
      machineId,
      now,
      teamSwitchChatroomId: chatroomId,
      command: { type: 'agent.stop', chatroomId },
    })
  );
  return { id, chatroomId };
}

describe.sequential('daemon.machineCommandInbox', () => {
  test('watch empty returns null', async () => {
    const sessionId = await owner();
    expect(
      await t.query(api.daemon.machineCommandInbox.watchNext, { sessionId, machineId })
    ).toEqual({ commandId: null });
  });
  test('watch returns id', async () => {
    const sessionId = await owner();
    const id = await put();
    expect(
      (await t.query(api.daemon.machineCommandInbox.watchNext, { sessionId, machineId })).commandId
    ).toBe(id);
  });
  test('watch ignores expired', async () => {
    const sessionId = await owner();
    await put(Date.now() - 600_000);
    expect(
      (await t.query(api.daemon.machineCommandInbox.watchNext, { sessionId, machineId })).commandId
    ).toBeNull();
  });
  test('lists pending and processing commands', async () => {
    const sessionId = await owner();
    await put();
    await put();
    const claimed = await t.mutation(api.daemon.machineCommandInbox.claimNext, {
      sessionId,
      machineId,
    });

    const rows = await t.query(api.daemon.machineCommandInbox.list, { sessionId, machineId });
    expect(rows).toHaveLength(2);
    expect(claimed).not.toBeNull();
    expect(rows.find((row) => row._id === claimed!.commandId)?.status).toBe('processing');
    expect(rows.map((row) => row.status).sort()).toEqual(['pending', 'processing']);
  });
  test('claim flattens payload', async () => {
    const sessionId = await owner();
    await put();
    const result = await t.mutation(api.daemon.machineCommandInbox.claimNext, {
      sessionId,
      machineId,
    });
    expect(result).toMatchObject({ machineId, type: 'daemon.ping' });
  });
  test('second claim differs', async () => {
    const sessionId = await owner();
    await put();
    const first = await t.mutation(api.daemon.machineCommandInbox.claimNext, {
      sessionId,
      machineId,
    });
    const second = await t.mutation(api.daemon.machineCommandInbox.claimNext, {
      sessionId,
      machineId,
    });
    expect(first).not.toBeNull();
    expect(second).toBeNull();
  });
  test('ack deletes row', async () => {
    const sessionId = await owner();
    await put();
    const row = await t.mutation(api.daemon.machineCommandInbox.claimNext, {
      sessionId,
      machineId,
    });
    expect(
      await t.mutation(api.daemon.machineCommandInbox.acknowledge, {
        sessionId,
        commandId: row!.commandId,
      })
    ).toEqual({ deleted: true });
  });
  test('renew is capped by deadline', async () => {
    const sessionId = await owner();
    await put();
    const row = await t.mutation(api.daemon.machineCommandInbox.claimNext, {
      sessionId,
      machineId,
    });
    const renewed = await t.mutation(api.daemon.machineCommandInbox.renewClaim, {
      sessionId,
      commandId: row!.commandId,
    });
    expect(renewed.leaseExpiresAt).toBeLessThanOrEqual(row!.deadline);
  });
  test('recover requeues expired lease', async () => {
    const sessionId = await owner();
    const id = await put();
    await t.mutation(api.daemon.machineCommandInbox.claimNext, { sessionId, machineId });
    await t.run(async (ctx) => {
      await ctx.db.patch(id, { leaseExpiresAt: Date.now() - 1 });
    });
    await t.mutation(internal.machineCommandCleanup.recoverExpiredClaims, {});
    const rows = await t.run((ctx) =>
      ctx.db
        .query('chatroom_machineCommandInbox')
        .withIndex('by_machine_status_deadline', (q) =>
          q.eq('machineId', machineId).eq('status', 'pending')
        )
        .collect()
    );
    expect(rows.length).toBeGreaterThan(0);
  });
  test('cleanup deletes expired rows', async () => {
    const id = await put(Date.now() - 600_000);
    await t.mutation(internal.machineCommandCleanup.cleanupExpiredMachineCommands, {});
    expect(await t.run((ctx) => ctx.db.get(id))).toBeNull();
  });
  test('recover requeues an ordinary stop after lease expiry past 120 seconds', async () => {
    const sessionId = await owner();
    // Enqueue 130 seconds ago: the old 2-minute deadline would already have expired.
    const { id, chatroomId } = await putStop(sessionId, Date.now() - 130_000);
    const firstClaim = await t.mutation(api.daemon.machineCommandInbox.claimNext, {
      sessionId,
      machineId,
    });
    expect(firstClaim).toMatchObject({ commandId: id, type: 'agent.stop', chatroomId });
    expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({
      status: 'processing',
      attemptCount: 1,
    });
    await t.run(async (ctx) => {
      await ctx.db.patch(id, { leaseExpiresAt: Date.now() - 1 });
    });

    await t.mutation(internal.machineCommandCleanup.recoverExpiredClaims, {});

    const pending = await t.run((ctx) =>
      ctx.db
        .query('chatroom_machineCommandInbox')
        .withIndex('by_machine_status_deadline', (q) =>
          q.eq('machineId', machineId).eq('status', 'pending')
        )
        .collect()
    );
    expect(pending).toHaveLength(1);
    expect(pending[0]!.command).toEqual({ type: 'agent.stop', chatroomId });
    expect(pending[0]!.attemptCount).toBe(1);
    expect(pending[0]!.deadline).toBe(Number.MAX_SAFE_INTEGER);

    const reclaimed = await t.mutation(api.daemon.machineCommandInbox.claimNext, {
      sessionId,
      machineId,
    });
    expect(reclaimed).toMatchObject({
      commandId: pending[0]!._id,
      type: 'agent.stop',
      chatroomId,
    });
    expect(await t.run((ctx) => ctx.db.get(pending[0]!._id))).toMatchObject({
      status: 'processing',
      attemptCount: 2,
    });
  });
  test('cleanup does not delete an ordinary stop row', async () => {
    const sessionId = await owner();
    const { id } = await putStop(sessionId, Date.now() - 600_000);
    await t.mutation(internal.machineCommandCleanup.cleanupExpiredMachineCommands, {});
    expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({
      status: 'pending',
      command: expect.objectContaining({ type: 'agent.stop' }),
    });
  });
  test('deleteCommand deletes an ordinary stop', async () => {
    const sessionId = await owner();
    const { id } = await putStop(sessionId);
    expect(
      await t.mutation(api.daemon.machineCommandInbox.deleteCommand, {
        sessionId,
        commandId: id,
      })
    ).toEqual({ deleted: true });
    expect(await t.run((ctx) => ctx.db.get(id))).toBeNull();
  });
  test('acknowledge deletes an ordinary stop', async () => {
    const sessionId = await owner();
    const { id } = await putStop(sessionId);
    await t.mutation(api.daemon.machineCommandInbox.claimNext, { sessionId, machineId });
    expect(
      await t.mutation(api.daemon.machineCommandInbox.acknowledge, {
        sessionId,
        commandId: id,
      })
    ).toEqual({ deleted: true });
    expect(await t.run((ctx) => ctx.db.get(id))).toBeNull();
  });
  test('deletes one command', async () => {
    const sessionId = await owner();
    const id = await put();
    expect(
      await t.mutation(api.daemon.machineCommandInbox.deleteCommand, {
        sessionId,
        commandId: id,
      })
    ).toEqual({ deleted: true });
    expect(await t.run((ctx) => ctx.db.get(id))).toBeNull();
  });
  test('deletes all pending and processing commands', async () => {
    const sessionId = await owner();
    await put();
    await put();
    await t.mutation(api.daemon.machineCommandInbox.claimNext, { sessionId, machineId });

    expect(
      await t.mutation(api.daemon.machineCommandInbox.deleteAll, { sessionId, machineId })
    ).toEqual({ deleted: 2, retainedStops: 0, deletedCount: 2 });
    expect(await t.query(api.daemon.machineCommandInbox.list, { sessionId, machineId })).toEqual(
      []
    );
  });

  test('a marked stop carrying a workspace id is rejected before any insert', async () => {
    const sessionId = await owner();
    const chatroomId = await newRoom(sessionId);
    const workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
      sessionId,
      chatroomId,
      machineId,
      workingDir: '/tmp/inbox-marked-workspace',
      hostname: 'test',
      registeredBy: 'test',
    });
    // Registering a workspace enqueues a git refresh; isolate the call under test.
    await clearRowsForMachine();
    // Historical rows can carry a scope beside the marker. The typed input
    // forbids it; this fixture exercises the runtime guard on the wire shape.
    const malformed = {
      machineId,
      now: Date.now(),
      teamSwitchChatroomId: chatroomId,
      command: { type: 'agent.stop', chatroomId, workspaceId },
    } as unknown as Parameters<typeof enqueueMachineCommand>[1];

    await expect(t.run((ctx) => enqueueMachineCommand(ctx, malformed))).rejects.toThrow(
      'teamSwitchChatroomId is only valid on a room-wide agent.stop for the same room'
    );
    expect(await rowsForMachine()).toEqual([]);
  });

  test('a marked stop whose room differs from the marker is rejected before any insert', async () => {
    const sessionId = await owner();
    const chatroomId = await newRoom(sessionId);
    const markerRoomId = await newRoom(sessionId);
    const malformed = {
      machineId,
      now: Date.now(),
      teamSwitchChatroomId: markerRoomId,
      command: { type: 'agent.stop', chatroomId },
    } as const;

    await expect(t.run((ctx) => enqueueMachineCommand(ctx, malformed))).rejects.toThrow(
      'teamSwitchChatroomId is only valid on a room-wide agent.stop for the same room'
    );
    expect(await rowsForMachine()).toEqual([]);
  });

  test('a marked team-switch stop claims before ordinary pending work', async () => {
    const sessionId = await owner();
    const { id, chatroomId } = await putMarked(sessionId);
    await put();

    const claimed = await t.mutation(api.daemon.machineCommandInbox.claimNext, {
      sessionId,
      machineId,
    });
    expect(claimed?.commandId).toBe(id);
    expect(claimed?.type).toBe('agent.stop');
    expect(claimed?.teamSwitchChatroomId).toBe(chatroomId);
  });

  test('lease recovery re-inserts a marked stop in place with the same id', async () => {
    const sessionId = await owner();
    const { id } = await putMarked(sessionId);
    await t.mutation(api.daemon.machineCommandInbox.claimNext, { sessionId, machineId });
    await t.run(async (ctx) => {
      await ctx.db.patch(id, { leaseExpiresAt: Date.now() - 1 });
    });

    await t.mutation(internal.machineCommandCleanup.recoverExpiredClaims, {});

    const row = await t.run((ctx) => ctx.db.get(id));
    expect(row?.status).toBe('pending');
    expect(row?.teamSwitchChatroomId).toBeDefined();
    const reclaimed = await t.mutation(api.daemon.machineCommandInbox.claimNext, {
      sessionId,
      machineId,
    });
    expect(reclaimed?.commandId).toBe(id);
  });

  test('renewal of a marked stop stays finite', async () => {
    const sessionId = await owner();
    await putMarked(sessionId);
    const claimed = await t.mutation(api.daemon.machineCommandInbox.claimNext, {
      sessionId,
      machineId,
    });
    const renewed = await t.mutation(api.daemon.machineCommandInbox.renewClaim, {
      sessionId,
      commandId: claimed!.commandId,
    });
    expect(renewed.leaseExpiresAt).toBeLessThan(claimed!.deadline);
    expect(Number.isFinite(renewed.leaseExpiresAt)).toBe(true);
  });

  test('generic acknowledgement does not delete a marked stop', async () => {
    const sessionId = await owner();
    const { id } = await putMarked(sessionId);
    await t.mutation(api.daemon.machineCommandInbox.claimNext, { sessionId, machineId });

    expect(
      await t.mutation(api.daemon.machineCommandInbox.acknowledge, {
        sessionId,
        commandId: id,
      })
    ).toEqual({ deleted: false });
    expect(await t.run((ctx) => ctx.db.get(id))).not.toBeNull();
  });

  test('maintenance deletion refuses markers and reports retained stops', async () => {
    const sessionId = await owner();
    const { id } = await putMarked(sessionId);
    const ordinary = await put();

    const single = await t.mutation(api.daemon.machineCommandInbox.deleteCommand, {
      sessionId,
      commandId: id,
    });
    expect(single.deleted).toBe(false);
    expect(single.reason).toBe('team_switch_in_progress');
    expect(await t.run((ctx) => ctx.db.get(id))).not.toBeNull();

    const bulk = await t.mutation(api.daemon.machineCommandInbox.deleteAll, {
      sessionId,
      machineId,
    });
    expect(bulk).toEqual({ deleted: 1, retainedStops: 1, deletedCount: 1 });
    expect(await t.run((ctx) => ctx.db.get(ordinary))).toBeNull();
    expect(await t.run((ctx) => ctx.db.get(id))).not.toBeNull();
  });

  test('claimNextBatch returns an empty array when nothing is pending', async () => {
    const sessionId = await owner();
    expect(
      await t.mutation(api.daemon.machineCommandInbox.claimNextBatch, {
        sessionId,
        machineId,
        limit: 10,
      })
    ).toEqual([]);
  });

  test('claimNextBatch returns the rows repeated claimNext calls would return, in order', async () => {
    const sessionId = await owner();
    const batchMachine = machineId;
    const sequentialMachine = `${machineId}-sequential`;
    await t.mutation(api.machines.register, {
      sessionId,
      machineId: sequentialMachine,
      hostname: 'test',
      os: 'linux',
      availableHarnesses: ['opencode-sdk'],
    });
    const base = Date.now();
    const enqueueMarkedStop = (
      targetMachine: string,
      chatroomId: Id<'chatroom_rooms'>,
      now: number
    ) =>
      t.run((ctx) =>
        enqueueMachineCommand(ctx, {
          machineId: targetMachine,
          now,
          teamSwitchChatroomId: chatroomId,
          command: { type: 'agent.stop', chatroomId },
        })
      );
    const enqueuePing = (targetMachine: string, now: number) =>
      t.run((ctx) =>
        enqueueMachineCommand(ctx, {
          machineId: targetMachine,
          now,
          command: { type: 'daemon.ping' },
        })
      );
    // Two marked stops by `createdAt`, then two ordinary rows by `deadline`.
    const seed = async (targetMachine: string) => {
      const stopRooms = [await newRoom(sessionId), await newRoom(sessionId)];
      const ids: Id<'chatroom_machineCommandInbox'>[] = [];
      for (const [index, chatroomId] of stopRooms.entries()) {
        ids.push(await enqueueMarkedStop(targetMachine, chatroomId, base - 4_000 + index * 500));
      }
      for (const now of [base - 2_000, base - 1_000]) {
        ids.push(await enqueuePing(targetMachine, now));
      }
      return ids;
    };
    const batchIds = await seed(batchMachine);
    const sequentialIds = await seed(sequentialMachine);

    const batch = await t.mutation(api.daemon.machineCommandInbox.claimNextBatch, {
      sessionId,
      machineId: batchMachine,
      limit: 10,
    });
    const sequential = [];
    for (let i = 0; i < 4; i++) {
      sequential.push(
        await t.mutation(api.daemon.machineCommandInbox.claimNext, {
          sessionId,
          machineId: sequentialMachine,
        })
      );
    }

    expect(batch.map((row) => row.type)).toEqual([
      'agent.stop',
      'agent.stop',
      'daemon.ping',
      'daemon.ping',
    ]);
    expect(batch.map((row) => row.commandId)).toEqual(batchIds);
    expect(sequential.map((row) => row?.commandId)).toEqual(sequentialIds);
    expect(batch.map((row) => [row.type, row.timestamp])).toEqual(
      sequential.map((row) => [row?.type, row?.timestamp])
    );
  });

  test('claimNextBatch skips expired rows', async () => {
    const sessionId = await owner();
    const expired = await put(Date.now() - 600_000);
    const fresh = await put();
    const batch = await t.mutation(api.daemon.machineCommandInbox.claimNextBatch, {
      sessionId,
      machineId,
      limit: 10,
    });
    expect(batch.map((row) => row.commandId)).toEqual([fresh]);
    expect((await t.run((ctx) => ctx.db.get(expired)))?.status).toBe('pending');
  });

  test('claimNextBatch clamps the limit and never repeats a row', async () => {
    const sessionId = await owner();
    const now = Date.now();
    await t.run(async (ctx) => {
      for (let i = 0; i < MACHINE_COMMAND_CLAIM_BATCH_MAX + 2; i++) {
        await enqueueMachineCommand(ctx, {
          machineId,
          now: now + i,
          command: { type: 'daemon.ping' },
        });
      }
    });

    const lowest = await t.mutation(api.daemon.machineCommandInbox.claimNextBatch, {
      sessionId,
      machineId,
      limit: 0,
    });
    expect(lowest).toHaveLength(1);
    const highest = await t.mutation(api.daemon.machineCommandInbox.claimNextBatch, {
      sessionId,
      machineId,
      limit: 1000,
    });
    expect(highest).toHaveLength(MACHINE_COMMAND_CLAIM_BATCH_MAX);
    const remaining = await t.mutation(api.daemon.machineCommandInbox.claimNextBatch, {
      sessionId,
      machineId,
      limit: 10,
    });
    expect(remaining).toHaveLength(1);
    expect(
      await t.mutation(api.daemon.machineCommandInbox.claimNextBatch, {
        sessionId,
        machineId,
        limit: 10,
      })
    ).toEqual([]);
    const ids = [...lowest, ...highest, ...remaining].map((row) => row.commandId);
    expect(new Set(ids).size).toBe(MACHINE_COMMAND_CLAIM_BATCH_MAX + 2);
  });

  test('claimNextBatch claims one row for a NaN limit and truncates a fractional limit', async () => {
    const sessionId = await owner();
    for (let i = 0; i < 4; i++) await put();
    const nan = await t.mutation(api.daemon.machineCommandInbox.claimNextBatch, {
      sessionId,
      machineId,
      limit: Number.NaN,
    });
    expect(nan).toHaveLength(1);
    const fractional = await t.mutation(api.daemon.machineCommandInbox.claimNextBatch, {
      sessionId,
      machineId,
      limit: 2.9,
    });
    expect(fractional).toHaveLength(2);
    expect(
      await t.mutation(api.daemon.machineCommandInbox.claimNextBatch, {
        sessionId,
        machineId,
        limit: 10,
      })
    ).toHaveLength(1);
  });

  test('claimNextBatch sets the lease, claimer and attempt count on every row', async () => {
    const sessionId = await owner();
    const first = await put();
    const second = await put();
    const batch = await t.mutation(api.daemon.machineCommandInbox.claimNextBatch, {
      sessionId,
      machineId,
      limit: 10,
    });
    expect(batch).toHaveLength(2);
    for (const row of [first, second]) {
      const stored = await t.run((ctx) => ctx.db.get(row));
      expect(stored).toMatchObject({
        status: 'processing',
        claimedBySessionId: sessionId,
        attemptCount: 1,
      });
      expect(stored!.leaseExpiresAt).toBeLessThanOrEqual(stored!.deadline);
    }
  });
});

describe.sequential('daemon.machineCommandInbox owner authentication', () => {
  test('renew, acknowledge and delete do not disclose an existing foreign command', async () => {
    await owner();
    const commandId = await put();
    const strangerSession = `inbox-stranger-${++n}` as SessionId;
    await t.mutation(api.auth.loginAnon, { sessionId: strangerSession });

    // An existing id and a missing id are indistinguishable to a nonowner.
    const absentId = (await t.run(async (ctx) => {
      const id = await ctx.db.insert('chatroom_machineCommandInbox', {
        machineId,
        command: { type: 'daemon.ping' },
        createdAt: Date.now(),
        deadline: Date.now() + 60_000,
        attemptCount: 0,
        status: 'pending',
      });
      await ctx.db.delete(id);
      return id;
    })) as unknown as Id<'chatroom_machineCommandInbox'>;

    for (const id of [commandId, absentId]) {
      await expect(
        t.mutation(api.daemon.machineCommandInbox.renewClaim, {
          sessionId: strangerSession,
          commandId: id,
        })
      ).rejects.toMatchObject({ data: { code: 'NOT_FOUND' } });
      expect(
        await t.mutation(api.daemon.machineCommandInbox.acknowledge, {
          sessionId: strangerSession,
          commandId: id,
        })
      ).toEqual({ deleted: false });
      expect(
        await t.mutation(api.daemon.machineCommandInbox.deleteCommand, {
          sessionId: strangerSession,
          commandId: id,
        })
      ).toEqual({ deleted: false });
    }
    // The owner's row is untouched by the probing.
    expect(await t.run((ctx) => ctx.db.get(commandId))).not.toBeNull();
  });

  test('a marked row whose room belongs to another owner is invisible and unrenewable', async () => {
    const sessionId = await owner();
    const otherOwner = `inbox-other-owner-${++n}` as SessionId;
    await t.mutation(api.auth.loginAnon, { sessionId: otherOwner });
    const chatroomId = await newRoom(otherOwner);
    const markedId = await t.run((ctx) =>
      ctx.db.insert('chatroom_machineCommandInbox', {
        machineId,
        command: { type: 'agent.stop', chatroomId },
        createdAt: Date.now(),
        deadline: Number.MAX_SAFE_INTEGER,
        attemptCount: 0,
        status: 'pending',
        teamSwitchChatroomId: chatroomId,
      })
    );

    expect(
      await t.query(api.daemon.machineCommandInbox.watchNext, { sessionId, machineId })
    ).toEqual({ commandId: null });
    expect(await t.query(api.daemon.machineCommandInbox.list, { sessionId, machineId })).toEqual(
      []
    );
    expect(
      await t.mutation(api.daemon.machineCommandInbox.claimNext, { sessionId, machineId })
    ).toBeNull();
    expect(
      await t.mutation(api.daemon.machineCommandInbox.claimNextBatch, {
        sessionId,
        machineId,
        limit: 10,
      })
    ).toEqual([]);
    expect(
      await t.mutation(api.daemon.machineCommandInbox.deleteCommand, {
        sessionId,
        commandId: markedId,
      })
    ).toEqual({ deleted: false });
    expect(await t.run((ctx) => ctx.db.get(markedId))).not.toBeNull();
  });
});
