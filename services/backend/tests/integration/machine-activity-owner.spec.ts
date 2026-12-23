/**
 * Room-owner authorization for machine-authenticated agent lifecycle writes.
 *
 * A machine may only read or write a room when the authenticated user owns both
 * the current machine registration and the room. Foreign and absent rooms must
 * be indistinguishable, and no victim projection, participant or inbox row may
 * change. Every variant also has an owned positive path so the tests cannot pass
 * by disabling delivery.
 */

import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { recordLastSentLaunchRequest } from '../../src/domain/usecase/agent/record-last-sent-launch-request';
import { registerWorkspace as registerWorkspaceUseCase } from '../../src/domain/usecase/workspace/register-workspace';
import { t } from '../../test.setup';
import {
  createDuoTeamChatroom,
  createTestSession,
  registerMachineWithDaemon,
} from '../helpers/integration';
import { TEST_MODEL_OPENCODE } from '../helpers/test-models';

let counter = 0;
const unique = (prefix: string) => `${prefix}-${++counter}-${Date.now()}`;

async function seedStatusRow(input: {
  chatroomId: Id<'chatroom_rooms'>;
  role: string;
  machineId?: string;
  workspaceId?: Id<'chatroom_workspaces'>;
  status?: 'offline' | 'starting' | 'waiting' | 'working' | 'stopping' | 'error';
  observedPid?: number;
  lastSeenAt?: number;
}) {
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_agentRoleStatusReadModel', {
      chatroomId: input.chatroomId,
      role: input.role,
      roleKind: 'persistent',
      status: input.status ?? 'waiting',
      projectedAt: 1,
      ...(input.lastSeenAt === undefined ? {} : { lastSeenAt: input.lastSeenAt }),
      ...(input.machineId === undefined ? {} : { machineId: input.machineId }),
      ...(input.workspaceId === undefined ? {} : { workspaceId: input.workspaceId }),
      ...(input.observedPid === undefined ? {} : { observedPid: input.observedPid }),
    })
  );
}

async function registerWorkspace(
  chatroomId: Id<'chatroom_rooms'>,
  machineId: string,
  workingDir: string
) {
  return await t.run((ctx) =>
    registerWorkspaceUseCase(ctx, {
      chatroomId,
      machineId,
      workingDir,
      hostname: 'test-host',
      registeredBy: 'test',
    })
  );
}

async function recordSnapshot(args: {
  chatroomId: Id<'chatroom_rooms'>;
  machineId: string;
  role: string;
  workingDir: string;
  workspaceId?: Id<'chatroom_workspaces'>;
  requestedBy: Id<'users'>;
}) {
  await t.run((ctx) =>
    recordLastSentLaunchRequest(ctx, {
      requestId: unique('request'),
      commandId: unique('command'),
      chatroomId: args.chatroomId,
      teamStructureId: 'duo@1',
      role: args.role,
      agentType: 'remote',
      machineId: args.machineId,
      agentHarness: 'opencode-sdk',
      model: TEST_MODEL_OPENCODE,
      workingDir: args.workingDir,
      reason: 'user.start',
      wantResume: false,
      requestedBy: args.requestedBy,
      requestedAt: Date.now(),
      ...(args.workspaceId === undefined ? {} : { workspaceId: args.workspaceId }),
    })
  );
}

async function seedParticipant(chatroomId: Id<'chatroom_rooms'>, role: string, machineId: string) {
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_participants', {
      chatroomId,
      role,
      machineId,
      agentType: 'remote',
      lastSeenAt: 50,
      lastStatus: 'waiting',
    })
  );
}

async function row(rowId: Id<'chatroom_agentRoleStatusReadModel'>) {
  return await t.run((ctx) => ctx.db.get('chatroom_agentRoleStatusReadModel', rowId));
}

async function setup(id: string) {
  const owner = await createTestSession(`${id}-owner`);
  const outsider = await createTestSession(`${id}-outsider`);
  const chatroomId = await createDuoTeamChatroom(owner.sessionId);

  const ownerMachine = `machine-${id}-owner`;
  const foreignMachine = `machine-${id}-foreign`;
  await registerMachineWithDaemon(owner.sessionId, ownerMachine);
  await registerMachineWithDaemon(outsider.sessionId, foreignMachine);

  const workspaceId = await registerWorkspace(chatroomId, ownerMachine, `/test/${id}`);
  const room = await t.run((ctx) => ctx.db.get('chatroom_rooms', chatroomId));
  if (!room) throw new Error('missing room');

  // Victim rows: one with no machine id, one stale foreign binding.
  const legacyRow = await seedStatusRow({
    chatroomId,
    role: 'builder',
    lastSeenAt: 100,
  });
  const staleRow = await seedStatusRow({
    chatroomId,
    role: 'planner',
    machineId: foreignMachine,
    lastSeenAt: 200,
  });
  // An owned, current row for positive paths.
  const ownedRow = await seedStatusRow({
    chatroomId,
    role: 'planner',
    machineId: ownerMachine,
    workspaceId,
    status: 'working',
    observedPid: 321,
    lastSeenAt: 300,
  });
  await recordSnapshot({
    chatroomId,
    machineId: ownerMachine,
    role: 'planner',
    workingDir: `/test/${id}`,
    workspaceId,
    requestedBy: room.ownerId,
  });
  // A stale foreign snapshot binding the attacker's machine to this room.
  await recordSnapshot({
    chatroomId,
    machineId: foreignMachine,
    role: 'builder',
    workingDir: `/test/${id}`,
    requestedBy: room.ownerId,
  });

  // A room the outsider owns, used to compare an unauthorized existing room
  // with a genuinely absent one.
  const outsiderRoom = await createDuoTeamChatroom(outsider.sessionId);
  const absentRoom = await t.run(async (ctx) => {
    const id = await ctx.db.insert('chatroom_rooms', {
      ownerId: room.ownerId,
      status: 'active',
      name: 'Gone',
    });
    await ctx.db.delete(id);
    return id;
  });

  return {
    owner,
    outsider,
    chatroomId,
    ownerMachine,
    foreignMachine,
    workspaceId,
    legacyRow,
    staleRow,
    ownedRow,
    outsiderRoom,
    absentRoom,
  };
}

describe('daemon lifecycle room-owner authorization', () => {
  test('start authorization is identical for a foreign and an absent room', async () => {
    const seeded = await setup('start-auth');

    for (const chatroomId of [seeded.chatroomId, seeded.outsiderRoom, seeded.absentRoom]) {
      const result = await t.mutation(api.machines.authorizeAgentStart, {
        sessionId: seeded.outsider.sessionId,
        machineId: seeded.foreignMachine,
        chatroomId,
        role: 'planner',
      });
      expect(result).toEqual({ allowed: false, reason: 'not_configured' });
    }

    const owned = await t.mutation(api.machines.authorizeAgentStart, {
      sessionId: seeded.owner.sessionId,
      machineId: seeded.ownerMachine,
      chatroomId: seeded.chatroomId,
      role: 'planner',
    });
    expect(owned).toEqual({ allowed: true });
  });

  test('direct heartbeat and lifecycle activity cannot touch victim rows', async () => {
    const seeded = await setup('activity');

    for (const role of ['builder', 'planner']) {
      const heartbeat = await t.mutation(api.machines.recordAgentActivityHeartbeat, {
        sessionId: seeded.outsider.sessionId,
        machineId: seeded.foreignMachine,
        fact: {
          kind: 'activity',
          chatroomId: seeded.chatroomId,
          role,
          action: 'get-next-task:started',
          revisionKey: `heartbeat-${role}`,
          emittedAt: Date.now(),
        },
      });
      expect(heartbeat).toEqual({
        success: true,
        skipped: true,
        rejectionReason: 'not_configured',
      });

      const lifecycle = await t.mutation(api.machines.projectAgentLifecycleFact, {
        sessionId: seeded.outsider.sessionId,
        machineId: seeded.foreignMachine,
        fact: {
          kind: 'activity',
          chatroomId: seeded.chatroomId,
          role,
          action: 'get-next-task:started',
          revisionKey: `lifecycle-${role}`,
          emittedAt: Date.now(),
        },
      });
      expect(lifecycle).toEqual({
        success: true,
        skipped: true,
        rejectionReason: 'not_configured',
      });
    }

    expect((await row(seeded.legacyRow))?.lastSeenAt).toBe(100);
    expect((await row(seeded.staleRow))?.lastSeenAt).toBe(200);

    // Owned positive path.
    const owned = await t.mutation(api.machines.recordAgentActivityHeartbeat, {
      sessionId: seeded.owner.sessionId,
      machineId: seeded.ownerMachine,
      fact: {
        kind: 'activity',
        chatroomId: seeded.chatroomId,
        role: 'planner',
        action: 'get-next-task:started',
        revisionKey: 'owned-heartbeat',
        emittedAt: 400,
      },
    });
    expect(owned).toEqual({ success: true });
    expect((await row(seeded.ownedRow))?.lastSeenAt).toBe(400);
  });

  test('status and exited cannot mutate a victim projection or participant', async () => {
    const seeded = await setup('status-exited');
    const participant = await seedParticipant(seeded.chatroomId, 'builder', seeded.foreignMachine);

    for (const fact of [
      {
        kind: 'status' as const,
        chatroomId: seeded.chatroomId,
        role: 'builder',
        status: 'working' as const,
        revisionKey: 'foreign-status',
        emittedAt: 500,
      },
    ]) {
      const result = await t.mutation(api.machines.projectAgentLifecycleFact, {
        sessionId: seeded.outsider.sessionId,
        machineId: seeded.foreignMachine,
        fact,
      });
      expect(result).toEqual({ success: true, skipped: true, rejectionReason: 'not_configured' });
    }

    for (const fact of [
      {
        kind: 'exited' as const,
        chatroomId: seeded.chatroomId,
        role: 'builder',
        pid: 50,
        revisionKey: 'foreign-exited',
        emittedAt: 500,
      },
    ]) {
      const result = await t.mutation(api.machines.projectAgentLifecycleFact, {
        sessionId: seeded.outsider.sessionId,
        machineId: seeded.foreignMachine,
        fact,
      });
      expect(result).toEqual({ success: true, skipped: true, rejectionReason: 'not_configured' });
    }

    expect((await row(seeded.legacyRow))?.status).toBe('waiting');
    const victimParticipant = await t.run((ctx) =>
      ctx.db.get('chatroom_participants', participant)
    );
    expect(victimParticipant?.lastSeenAt).toBe(50);
    expect(victimParticipant?.lastStatus).toBe('waiting');

    // Owned positive status path.
    const ownedStatus = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: seeded.owner.sessionId,
      machineId: seeded.ownerMachine,
      fact: {
        kind: 'status',
        chatroomId: seeded.chatroomId,
        role: 'planner',
        status: 'waiting',
        revisionKey: 'owned-status',
        emittedAt: 600,
      },
    });
    expect(ownedStatus.success).toBe(true);
    expect(ownedStatus.skipped).toBeFalsy();
    expect((await row(seeded.ownedRow))?.status).toBe('waiting');
  });

  test('cleared_all_pids validates each distinct room and clears only owned rows', async () => {
    const seeded = await setup('mixed-clear');
    const outsiderRow = await seedStatusRow({
      chatroomId: seeded.outsiderRoom,
      role: 'planner',
      machineId: seeded.ownerMachine,
      observedPid: 777,
    });

    const result = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: seeded.owner.sessionId,
      machineId: seeded.ownerMachine,
      fact: { kind: 'cleared_all_pids', revisionKey: 'clear-all', emittedAt: 700 },
    });
    expect(result.success).toBe(true);
    expect(result.clearedCount).toBe(1);

    expect((await row(seeded.ownedRow))?.observedPid).toBeUndefined();
    expect((await row(outsiderRow))?.observedPid).toBe(777);
  });

  test('a foreign machine cannot complete a real claimed marked stop', async () => {
    const seeded = await setup('marked-complete');
    // `builder` is retained across duo -> trio, so the completion has a row to
    // reset on the owner's machine.
    const retained = await seedStatusRow({
      chatroomId: seeded.chatroomId,
      role: 'builder',
      machineId: seeded.ownerMachine,
      workspaceId: seeded.workspaceId,
      status: 'working',
      observedPid: 321,
      lastSeenAt: 300,
    });
    const switched = await t.mutation(api.chatrooms.updateTeam, {
      sessionId: seeded.owner.sessionId,
      chatroomId: seeded.chatroomId,
      teamStructureId: 'trio@1',
      confirmation: 'explicit',
    });
    if (switched.outcome !== 'switched') throw new Error('expected switched');
    const marked = await t.run((ctx) =>
      ctx.db
        .query('chatroom_machineCommandInbox')
        .withIndex('by_team_switch_chatroom_machine', (q) =>
          q.eq('teamSwitchChatroomId', seeded.chatroomId)
        )
        .collect()
    );
    const marker = marked.find((m) => m.machineId === seeded.ownerMachine);
    if (!marker) throw new Error('expected owner marker');
    const head = await t.query(api.daemon.machineActionStream.getHead, {
      sessionId: seeded.owner.sessionId,
      machineId: seeded.ownerMachine,
    });
    await t.mutation(api.daemon.machineActionStream.acknowledge, {
      sessionId: seeded.owner.sessionId,
      machineId: seeded.ownerMachine,
      streamId: head.streamId,
      appliedSeq: head.seq,
    });

    const foreign = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: seeded.outsider.sessionId,
      machineId: seeded.foreignMachine,
      outboxOrder: { journalId: 'journal-foreign', sequence: 1 },
      fact: {
        kind: 'chatroom_shutdown_complete',
        chatroomId: seeded.chatroomId,
        commandId: marker._id,
        stopProof: 'verified-targets',
        stoppedTargets: [{ role: 'builder' }],
        revisionKey: 'foreign-complete',
        emittedAt: 800,
      },
    });
    expect(foreign).toEqual({ success: true, skipped: true, rejectionReason: 'not_configured' });
    expect(await t.run((ctx) => ctx.db.get(marker._id))).not.toBeNull();
    expect((await row(retained))?.observedPid).toBe(321);

    const owned = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: seeded.owner.sessionId,
      machineId: seeded.ownerMachine,
      outboxOrder: { journalId: 'journal-owner', sequence: 1 },
      fact: {
        kind: 'chatroom_shutdown_complete',
        chatroomId: seeded.chatroomId,
        commandId: marker._id,
        stopProof: 'verified-targets',
        stoppedTargets: [{ role: 'builder' }],
        revisionKey: 'owned-complete',
        emittedAt: 800,
      },
    });
    expect(owned.skipped).toBeFalsy();
    expect(await t.run((ctx) => ctx.db.get(marker._id))).toBeNull();
    expect((await row(retained))?.observedPid).toBeUndefined();
    expect((await row(retained))?.status).toBe('offline');
  });

  test('switch preflight never reads a foreign queue partition', async () => {
    const seeded = await setup('foreign-queue');
    // More than the shared command budget, all on the foreign machine and
    // naming this room. A preflight that read them would overflow.
    await t.run(async (ctx) => {
      for (let i = 0; i < 600; i++) {
        await ctx.db.insert('chatroom_machineCommandInbox', {
          machineId: seeded.foreignMachine,
          command: {
            type: 'agent.requestStart',
            requestId: `foreign-${i}`,
            chatroomId: seeded.chatroomId,
            role: 'builder',
            agentHarness: 'opencode-sdk',
            model: TEST_MODEL_OPENCODE,
            workingDir: `/test/${i}`,
            reason: 'user.start',
            wantResume: false,
          },
          createdAt: i,
          deadline: Number.MAX_SAFE_INTEGER,
          attemptCount: 0,
          status: 'pending',
        });
      }
    });

    const switched = await t.mutation(api.chatrooms.updateTeam, {
      sessionId: seeded.owner.sessionId,
      chatroomId: seeded.chatroomId,
      teamStructureId: 'solo@1',
      confirmation: 'explicit',
    });
    expect(switched.outcome).toBe('switched');

    const foreignRows = await t.run((ctx) =>
      ctx.db
        .query('chatroom_machineCommandInbox')
        .withIndex('by_machine_status_deadline', (q) =>
          q.eq('machineId', seeded.foreignMachine).eq('status', 'pending')
        )
        .collect()
    );
    expect(foreignRows).toHaveLength(600);
  });
});
