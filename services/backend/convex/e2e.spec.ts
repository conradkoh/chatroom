import type { SessionId } from 'convex-helpers/server/sessions';
import { afterEach, expect, test, vi } from 'vitest';

import { t } from '../test.setup';
import { api, internal } from './_generated/api';
import { createDuoTeamChatroom, createTestSession } from '../tests/helpers/integration';

afterEach(() => {
  vi.unstubAllEnvs();
});

test('promoteSessionToSystemAdmin throws FORBIDDEN when env disabled', async () => {
  const sessionId = `e2e-forbidden-${Math.random().toString(36).slice(2)}` as SessionId;
  await t.mutation(api.auth.loginAnon, { sessionId });

  await expect(
    t.mutation(api.e2e.promoteSessionToSystemAdmin, { sessionId })
  ).rejects.toMatchObject({
    data: { code: 'FORBIDDEN' },
  });
});

test('promoteSessionToSystemAdmin promotes user when env enabled', async () => {
  vi.stubEnv('E2E_SEEDING_ENABLED', 'true');
  const sessionId = `e2e-promote-${Math.random().toString(36).slice(2)}` as SessionId;
  const login = await t.mutation(api.auth.loginAnon, { sessionId });
  expect(login.success).toBe(true);
  expect(login.userId).toBeDefined();

  const result = await t.mutation(api.e2e.promoteSessionToSystemAdmin, { sessionId });
  expect(result.success).toBe(true);

  const user = await t.run((ctx) => ctx.db.get('users', login.userId));
  expect(user?.accessLevel).toBe('system_admin');
});

test('seedPromptRecord throws FORBIDDEN when env disabled', async () => {
  const { sessionId } = await createTestSession(
    `e2e-seed-forbidden-${Math.random().toString(36).slice(2)}`
  );
  const chatroomId = await createDuoTeamChatroom(sessionId);
  const handoff = await t.mutation(api.messages.handoff, {
    sessionId,
    chatroomId,
    senderRole: 'planner',
    content: 'Any handoff',
    targetRole: 'builder',
  });
  if (handoff.messageId === null) throw new Error('handoff message missing');

  await expect(
    t.mutation(api.e2e.seedPromptRecord, {
      sessionId,
      chatroomId,
      messageId: handoff.messageId,
      scenario: 'record',
    })
  ).rejects.toMatchObject({ data: { code: 'FORBIDDEN' } });
});

test('seedPromptRecord seeds a header and artifacts read back through getRecord', async () => {
  vi.stubEnv('E2E_SEEDING_ENABLED', 'true');
  const { sessionId } = await createTestSession(
    `e2e-seed-record-${Math.random().toString(36).slice(2)}`
  );
  const chatroomId = await createDuoTeamChatroom(sessionId);

  const handoff = await t.mutation(api.messages.handoff, {
    sessionId,
    chatroomId,
    senderRole: 'planner',
    content: 'Build the feature',
    targetRole: 'builder',
  });
  expect(handoff.success).toBe(true);
  if (handoff.messageId === null) throw new Error('handoff message missing');

  await t.mutation(api.e2e.seedPromptRecord, {
    sessionId,
    chatroomId,
    messageId: handoff.messageId,
    scenario: 'record',
    systemText: 'seeded system prompt',
    deliveryText: 'seeded delivery prompt',
    templateText: 'seeded handoff template',
  });

  const record = await t.query(api.promptRecords.getRecord, {
    sessionId,
    chatroomId,
    messageId: handoff.messageId,
  });
  expect(record.kind).toBe('record');
  if (record.kind !== 'record') return;
  expect(record.systemPrompt).toMatchObject({
    kind: 'captured',
    format: 'dedicated_system',
    text: 'seeded system prompt',
  });
  expect(record.deliveryPrompt).toMatchObject({
    kind: 'captured',
    text: 'seeded delivery prompt',
  });
  expect(record.handoffTemplate).toMatchObject({
    kind: 'captured',
    fromRole: 'planner',
    targetRole: 'builder',
    text: 'seeded handoff template',
  });
});

test('seedPromptRecord rejects a message from another room', async () => {
  vi.stubEnv('E2E_SEEDING_ENABLED', 'true');
  const { sessionId } = await createTestSession(
    `e2e-seed-foreign-${Math.random().toString(36).slice(2)}`
  );
  const firstRoom = await createDuoTeamChatroom(sessionId);
  const secondRoom = await createDuoTeamChatroom(sessionId);

  const handoff = await t.mutation(api.messages.handoff, {
    sessionId,
    chatroomId: secondRoom,
    senderRole: 'planner',
    content: 'Other room handoff',
    targetRole: 'builder',
  });
  if (handoff.messageId === null) throw new Error('handoff message missing');

  await expect(
    t.mutation(api.e2e.seedPromptRecord, {
      sessionId,
      chatroomId: firstRoom,
      messageId: handoff.messageId,
      scenario: 'delivery_only',
    })
  ).rejects.toMatchObject({ data: { code: 'ACCESS_DENIED' } });
});

test('seedEphemeralMachine throws FORBIDDEN when env disabled', async () => {
  const { sessionId } = await createTestSession(
    `e2e-ephemeral-forbidden-${Math.random().toString(36).slice(2)}`
  );

  await expect(
    t.mutation(api.e2e.seedEphemeralMachine, {
      sessionId,
      machineId: 'e2e-ephemeral-forbidden',
      fleetImage: 'chatroom-ephemeral:1.166.0',
      fleetCreatedAt: Date.now(),
    })
  ).rejects.toMatchObject({ data: { code: 'FORBIDDEN' } });

  const row = await t.run((ctx) =>
    ctx.db
      .query('chatroom_machines')
      .withIndex('by_machineId', (q) => q.eq('machineId', 'e2e-ephemeral-forbidden'))
      .first()
  );
  expect(row).toBeNull();
});

test('seedEphemeralMachine writes the online and offline legs', async () => {
  vi.stubEnv('E2E_SEEDING_ENABLED', 'true');
  const { sessionId } = await createTestSession(
    `e2e-ephemeral-${Math.random().toString(36).slice(2)}`
  );
  const userId = await t.run(async (ctx) => {
    const session = await ctx.db
      .query('sessions')
      .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
      .first();
    if (!session?.userId) throw new Error('session has no user');
    return session.userId;
  });
  const fleetCreatedAt = Date.now() - 60_000;

  await t.mutation(api.e2e.seedEphemeralMachine, {
    sessionId,
    machineId: 'e2e-ephemeral-online',
    fleetImage: 'chatroom-ephemeral:1.166.0',
    fleetCreatedAt,
    online: true,
  });

  const online = await t.run(async (ctx) => {
    const row = await ctx.db
      .query('chatroom_machines')
      .withIndex('by_machineId', (q) => q.eq('machineId', 'e2e-ephemeral-online'))
      .first();
    const status = await ctx.db
      .query('chatroom_machineStatus')
      .withIndex('by_machineId', (q) => q.eq('machineId', 'e2e-ephemeral-online'))
      .first();
    return { row, status };
  });
  expect(online.row).toMatchObject({
    userId,
    type: 'ephemeral',
    fleetImage: 'chatroom-ephemeral:1.166.0',
    fleetCreatedAt,
  });
  expect(online.status?.status).toBe('online');

  const lastSeenAt = Date.now() - 5 * 60_000;
  await t.mutation(api.e2e.seedEphemeralMachine, {
    sessionId,
    machineId: 'e2e-ephemeral-offline',
    fleetImage: 'chatroom-ephemeral:1.166.0',
    fleetCreatedAt,
    online: false,
    lastSeenAt,
  });

  const offline = await t.run(async (ctx) => {
    const status = await ctx.db
      .query('chatroom_machineStatus')
      .withIndex('by_machineId', (q) => q.eq('machineId', 'e2e-ephemeral-offline'))
      .first();
    const liveness = await ctx.db
      .query('chatroom_machineLiveness')
      .withIndex('by_machineId', (q) => q.eq('machineId', 'e2e-ephemeral-offline'))
      .first();
    return { status, liveness };
  });
  expect(offline.status).toBeNull();
  expect(offline.liveness?.lastSeenAt).toBe(lastSeenAt);
});

test('seedEphemeralChatroomSurfaces throws FORBIDDEN when env disabled', async () => {
  const { sessionId } = await createTestSession(
    `e2e-seed-ephemeral-forbidden-${Math.random().toString(36).slice(2)}`
  );
  const parentChatroomId = await createDuoTeamChatroom(sessionId);

  await expect(
    t.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
      sessionId,
      parentChatroomId,
      eligibility: 'eligible',
    })
  ).rejects.toMatchObject({ data: { code: 'FORBIDDEN' } });
});

test('seedEphemeralChatroomSurfaces seeds one eligibility answer per scenario', async () => {
  vi.stubEnv('E2E_SEEDING_ENABLED', 'true');
  const { sessionId } = await createTestSession(
    `e2e-seed-ephemeral-eligibility-${Math.random().toString(36).slice(2)}`
  );
  const parentChatroomId = await createDuoTeamChatroom(sessionId);

  const scenarios = [
    { scenario: 'workspace-missing', reason: 'workspace-missing' },
    { scenario: 'host-offline', reason: 'host-offline' },
    { scenario: 'host-unbound', reason: 'host-unbound' },
    { scenario: 'docker-unknown', reason: 'docker-unknown' },
    { scenario: 'docker-unavailable', reason: 'docker-unavailable' },
    { scenario: 'eligible', reason: undefined },
  ] as const;

  for (const entry of scenarios) {
    await t.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
      sessionId,
      parentChatroomId,
      eligibility: entry.scenario,
    });
    const eligibility = await t.query(api.chatrooms.getEphemeralEligibility, {
      sessionId,
      parentChatroomId,
    });
    if (entry.reason === undefined) {
      expect(eligibility).toMatchObject({ eligible: true });
    } else {
      expect(eligibility).toMatchObject({ eligible: false, reason: entry.reason });
    }
  }
});

test('seedEphemeralChatroomSurfaces registers the seeded machine and reset removes only it', async () => {
  vi.stubEnv('E2E_SEEDING_ENABLED', 'true');
  const { sessionId } = await createTestSession(
    `e2e-seed-ephemeral-machine-${Math.random().toString(36).slice(2)}`
  );
  const parentChatroomId = await createDuoTeamChatroom(sessionId);
  await t.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId,
    parentChatroomId,
    eligibility: 'eligible',
  });

  const workspaces = await t.query(api.workspaces.listWorkspacesForChatroom, {
    sessionId,
    chatroomId: parentChatroomId,
  });
  expect(workspaces).toHaveLength(1);
  const machineId = workspaces[0]?.machineId;
  if (machineId === undefined) throw new Error('missing seeded workspace machine');

  // The owner-only command queue query is the page's first machine query.
  await expect(
    t.query(api.daemon.machineCommandInbox.list, { sessionId, machineId })
  ).resolves.toEqual([]);

  // A real machine on the same parent is user-owned data the reset must keep.
  const room = await t.run((ctx) => ctx.db.get('chatroom_rooms', parentChatroomId));
  const userId = room?.ownerId;
  if (userId === undefined) throw new Error('missing chatroom owner');
  const realMachineId = `e2e-run-real-${Math.random().toString(36).slice(2)}`;
  await t.run(async (ctx) => {
    await ctx.db.insert('chatroom_machines', {
      machineId: realMachineId,
      userId,
      hostname: 'e2e-real-host',
      os: 'linux',
      registeredAt: Date.now(),
    });
    await ctx.db.insert('chatroom_workspaces', {
      chatroomId: parentChatroomId,
      machineId: realMachineId,
      workingDir: '/tmp/e2e-real-workspace',
      hostname: 'e2e-real-host',
      registeredAt: Date.now(),
      registeredBy: 'e2e',
    });
  });

  // The reset runs before the next scenario; it must remove the seeded machine.
  await t.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId,
    parentChatroomId,
    eligibility: 'workspace-missing',
  });
  const machineAfterReset = await t.run((ctx) =>
    ctx.db
      .query('chatroom_machines')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .first()
  );
  expect(machineAfterReset).toBeNull();
  const realMachineAfterReset = await t.run((ctx) =>
    ctx.db
      .query('chatroom_machines')
      .withIndex('by_machineId', (q) => q.eq('machineId', realMachineId))
      .first()
  );
  expect(realMachineAfterReset?.machineId).toBe(realMachineId);
});

test('seedEphemeralChatroomSurfaces keeps a starting child through a sweep', async () => {
  vi.stubEnv('E2E_SEEDING_ENABLED', 'true');
  const { sessionId } = await createTestSession(
    `e2e-seed-ephemeral-sweep-${Math.random().toString(36).slice(2)}`
  );
  const parentChatroomId = await createDuoTeamChatroom(sessionId);
  await t.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId,
    parentChatroomId,
    children: [{ phase: 'starting', name: 'Starting child' }],
  });

  // A live sweep runs while a spec is open; a seeded run must keep its phase.
  await t.mutation(internal.ephemeralStarts.sweep, {});

  const children = await t.query(api.chatrooms.listEphemeralChildren, {
    sessionId,
    parentChatroomId,
  });
  expect(children.map((child) => child.phase)).toEqual(['starting']);
});

test('seedEphemeralChatroomSurfaces seeds all six child phases', async () => {
  vi.stubEnv('E2E_SEEDING_ENABLED', 'true');
  const { sessionId } = await createTestSession(
    `e2e-seed-ephemeral-children-${Math.random().toString(36).slice(2)}`
  );
  const parentChatroomId = await createDuoTeamChatroom(sessionId);

  const phases = ['preparing', 'starting', 'ready', 'failed', 'deleting', 'delete-failed'] as const;
  const result = await t.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId,
    parentChatroomId,
    children: phases.map((phase) => ({
      phase,
      name: `Child ${phase}`,
      ...(phase === 'failed'
        ? { errorCategory: 'docker-unavailable' as const, failedStep: 'prepare-image' as const }
        : {}),
      ...(phase === 'delete-failed' ? { deleteError: 'host-offline' } : {}),
    })),
  });
  expect(result.childChatroomIds).toHaveLength(phases.length);

  const children = await t.query(api.chatrooms.listEphemeralChildren, {
    sessionId,
    parentChatroomId,
  });
  expect(children.map((child) => child.phase).sort()).toEqual([...phases].sort());
  const failed = children.find((child) => child.phase === 'failed');
  expect(failed).toMatchObject({
    errorCategory: 'docker-unavailable',
    failedStep: 'prepare-image',
  });
  const deleteFailed = children.find((child) => child.phase === 'delete-failed');
  expect(deleteFailed?.deleteError).toBe('host-offline');
});

test('seedEphemeralChatroomSurfaces rejects an ephemeral parent', async () => {
  vi.stubEnv('E2E_SEEDING_ENABLED', 'true');
  const { sessionId } = await createTestSession(
    `e2e-seed-ephemeral-parent-${Math.random().toString(36).slice(2)}`
  );
  const parentChatroomId = await createDuoTeamChatroom(sessionId);
  const seeded = await t.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId,
    parentChatroomId,
    children: [{ phase: 'preparing' }],
  });
  const ephemeralParentId = seeded.childChatroomIds[0];
  if (ephemeralParentId === undefined) throw new Error('missing seeded child');

  await expect(
    t.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
      sessionId,
      parentChatroomId: ephemeralParentId,
      children: [{ phase: 'preparing' }],
    })
  ).rejects.toMatchObject({ data: { code: 'INVALID_STATE' } });
});
