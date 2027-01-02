import type { SessionId } from 'convex-helpers/server/sessions';
import { afterEach, expect, test, vi } from 'vitest';

import { t } from '../test.setup';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { createDuoTeamChatroom, createTestSession } from '../tests/helpers/integration';

afterEach(() => {
  vi.unstubAllEnvs();
});

/** The machine id the seeded parent workspace names. */
async function readSeededWorkspaceMachineId(
  parentChatroomId: Id<'chatroom_rooms'>
): Promise<string> {
  const workspaces = await t.run((ctx) =>
    ctx.db
      .query('chatroom_workspaces')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', parentChatroomId))
      .collect()
  );
  const machineId = workspaces[0]?.machineId;
  if (!machineId) throw new Error('missing seeded workspace machine');
  return machineId;
}

test('promoteSessionToSystemAdmin throws FORBIDDEN when env disabled', async () => {
  const sessionId = `e2e-forbidden-${Math.random().toString(36).slice(2)}` as SessionId;
  await t.mutation(api.auth.loginAnon, { sessionId });

  await expect(
    t.mutation(api.e2e.promoteSessionToSystemAdmin, { sessionId })
  ).rejects.toMatchObject({
    data: { code: 'FORBIDDEN', message: 'This action is not available' },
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
      ...(phase === 'failed' ? { errorCategory: 'workspace-copy-failed' as const } : {}),
      ...(phase === 'delete-failed' ? { deleteError: 'host-offline' } : {}),
    })),
  });
  expect(result.childChatroomIds).toHaveLength(phases.length);

  const firstChildId = result.childChatroomIds[0]!;
  const structure = await t.query(api.chatrooms.getTeamStructureForChatroom, {
    sessionId,
    chatroomId: firstChildId,
  });
  expect(structure).toMatchObject({ teamId: 'duo', teamStructureId: 'duo@1' });

  const children = await t.query(api.chatrooms.listEphemeralChildren, {
    sessionId,
    parentChatroomId,
  });
  expect(children.map((child) => child.phase).sort()).toEqual([...phases].sort());
  const failed = children.find((child) => child.phase === 'failed');
  expect(failed).toMatchObject({
    errorCategory: 'workspace-copy-failed',
  });
  expect(failed?.failedStep).toBeUndefined();
  const deleteFailed = children.find((child) => child.phase === 'delete-failed');
  expect(deleteFailed?.deleteError).toBe('host-offline');
});

test('seedEphemeralChatroomSurfaces seeds a child workspace and head branch', async () => {
  vi.stubEnv('E2E_SEEDING_ENABLED', 'true');
  const { sessionId, userId } = await createTestSession(`e2e-child-branch-${crypto.randomUUID()}`);
  const parentChatroomId = await createDuoTeamChatroom(sessionId);
  const { childChatroomIds } = await t.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId,
    parentChatroomId,
    children: [
      { phase: 'ready', name: 'Branch child', branch: 'feat/invoices' },
      { phase: 'ready', name: 'Detached child', branch: 'HEAD' },
      { phase: 'ready', name: 'No branch child' },
    ],
  });
  const [branchId, detachedId, noneId] = childChatroomIds;

  const children = await t.query(api.chatrooms.listEphemeralChildren, {
    sessionId,
    parentChatroomId,
  });
  expect(children.find((child) => child.chatroomId === branchId)?.branch).toBe('feat/invoices');
  expect(children.find((child) => child.chatroomId === detachedId)?.branch).toBe('HEAD');
  expect(children.find((child) => child.chatroomId === noneId)).not.toHaveProperty('branch');

  const workspaces = await t.run((ctx) =>
    ctx.db
      .query('chatroom_workspaces')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', branchId!))
      .collect()
  );
  expect(workspaces).toHaveLength(1);
  const workspace = workspaces[0]!;
  expect(workspace.machineId.startsWith('e2e-ephemeral-')).toBe(true);
  const machine = await t.run((ctx) =>
    ctx.db
      .query('chatroom_machines')
      .withIndex('by_machineId', (q) => q.eq('machineId', workspace.machineId))
      .first()
  );
  expect(machine).toMatchObject({ userId });
  const primaries = await t.run((ctx) =>
    ctx.db
      .query('chatroom_primaryWorkspaces')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', branchId!))
      .collect()
  );
  expect(primaries).toHaveLength(1);
  expect(primaries[0]?.workspaceId).toBe(workspace._id);
  const head = await t.run((ctx) =>
    ctx.db
      .query('chatroom_workspaceGitHead')
      .withIndex('by_machine_workingDir', (q) =>
        q.eq('machineId', workspace.machineId).eq('workingDir', workspace.workingDir)
      )
      .first()
  );
  expect(head).toMatchObject({ status: 'available', branch: 'feat/invoices' });

  const noneWorkspaces = await t.run((ctx) =>
    ctx.db
      .query('chatroom_workspaces')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', noneId!))
      .collect()
  );
  expect(noneWorkspaces).toHaveLength(0);
});

test('a seeded child branch updates through patchWorkspaceGitState', async () => {
  vi.stubEnv('E2E_SEEDING_ENABLED', 'true');
  const { sessionId } = await createTestSession(`e2e-child-branch-patch-${crypto.randomUUID()}`);
  const parentChatroomId = await createDuoTeamChatroom(sessionId);
  const { childChatroomIds } = await t.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId,
    parentChatroomId,
    children: [{ phase: 'ready', name: 'Live child', branch: 'feat/invoices' }],
  });
  const childId = childChatroomIds[0]!;

  const [workspace] = await t.query(api.workspaces.listWorkspacesForChatroom, {
    sessionId,
    chatroomId: childId,
  });
  if (workspace === undefined) throw new Error('missing seeded child workspace');

  const result = await t.mutation(api.workspaces.patchWorkspaceGitState, {
    sessionId,
    machineId: workspace.machineId,
    workingDir: workspace.workingDir,
    unit: { kind: 'head', status: 'available', branch: 'feat/late' },
  });
  expect(result).toEqual({ applied: true });

  const children = await t.query(api.chatrooms.listEphemeralChildren, {
    sessionId,
    parentChatroomId,
  });
  expect(children.find((child) => child.chatroomId === childId)?.branch).toBe('feat/late');
});

test('re-seeding deletes the seeded child workspace, primary selection, head row and machine', async () => {
  vi.stubEnv('E2E_SEEDING_ENABLED', 'true');
  const { sessionId } = await createTestSession(`e2e-child-branch-reset-${crypto.randomUUID()}`);
  const parentChatroomId = await createDuoTeamChatroom(sessionId);
  const seed = (children: { phase: 'ready'; name: string; branch?: string }[]) =>
    t.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
      sessionId,
      parentChatroomId,
      children,
    });

  const first = await seed([{ phase: 'ready', name: 'Branch child', branch: 'feat/invoices' }]);
  const firstChildId = first.childChatroomIds[0]!;
  const firstWorkspaces = await t.run((ctx) =>
    ctx.db
      .query('chatroom_workspaces')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', firstChildId))
      .collect()
  );
  expect(firstWorkspaces).toHaveLength(1);
  const { machineId, workingDir } = firstWorkspaces[0]!;

  await seed([{ phase: 'ready', name: 'Next child' }]);

  expect(
    await t.run((ctx) =>
      ctx.db
        .query('chatroom_workspaces')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', firstChildId))
        .collect()
    )
  ).toHaveLength(0);
  expect(
    await t.run((ctx) =>
      ctx.db
        .query('chatroom_primaryWorkspaces')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', firstChildId))
        .collect()
    )
  ).toHaveLength(0);
  expect(
    await t.run((ctx) =>
      ctx.db
        .query('chatroom_workspaceGitHead')
        .withIndex('by_machine_workingDir', (q) =>
          q.eq('machineId', machineId).eq('workingDir', workingDir)
        )
        .collect()
    )
  ).toHaveLength(0);
  expect(
    await t.run((ctx) =>
      ctx.db
        .query('chatroom_machines')
        .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
        .first()
    )
  ).toBeNull();
});

test('seedEphemeralChatroomSurfaces exposes activity, unread and completed cleanup states', async () => {
  vi.stubEnv('E2E_SEEDING_ENABLED', 'true');
  const { sessionId } = await createTestSession(`e2e-child-status-${crypto.randomUUID()}`);
  const parentChatroomId = await createDuoTeamChatroom(sessionId);
  const { childChatroomIds } = await t.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId,
    parentChatroomId,
    children: [
      { phase: 'ready', agentStatus: 'working', hasUnread: true },
      { phase: 'ready', completed: true, cleanupState: 'pending' },
      { phase: 'ready', completed: true, cleanupState: 'failed' },
    ],
  });
  const [readyId, pendingId, failedId] = childChatroomIds;
  const children = await t.query(api.chatrooms.listEphemeralChildren, {
    sessionId,
    parentChatroomId,
  });
  expect(children.find((child) => child.chatroomId === readyId)).toMatchObject({
    completed: false,
    hasUnread: true,
  });
  expect(children.find((child) => child.chatroomId === pendingId)).toMatchObject({
    completed: true,
    cleanupState: 'pending',
  });
  expect(children.find((child) => child.chatroomId === failedId)).toMatchObject({
    completed: true,
    cleanupState: 'failed',
    deleteError: 'host-offline',
  });
  expect(
    await t.query(api.agents.getChatroomStatus, { sessionId, chatroomId: readyId! })
  ).toMatchObject({ activityStatus: 'working', remoteAgentStatus: 'running', canStop: true });
  await t.mutation(api.chatrooms.retryEphemeralCompletionCleanup, {
    sessionId,
    chatroomId: failedId!,
  });
  await t.mutation(api.chatrooms.complete, { sessionId, chatroomId: readyId! });
  const after = await t.query(api.chatrooms.listEphemeralChildren, { sessionId, parentChatroomId });
  expect(after.find((child) => child.chatroomId === readyId)).toMatchObject({
    completed: true,
    cleanupState: 'pending',
  });
  expect(after.find((child) => child.chatroomId === failedId)).toMatchObject({
    completed: true,
    cleanupState: 'pending',
  });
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

test('the seeded ephemeral workspace answers the machine command queue', async () => {
  vi.stubEnv('E2E_SEEDING_ENABLED', 'true');
  const { sessionId } = await createTestSession(
    `e2e-seed-ephemeral-owner-${Math.random().toString(36).slice(2)}`
  );
  const parentChatroomId = await createDuoTeamChatroom(sessionId);
  await t.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId,
    parentChatroomId,
    eligibility: 'eligible',
  });

  // The chatroom page reads this query on every render. An unowned machine row
  // makes it throw NOT_AUTHORIZED_MACHINE and blanks the whole page.
  const machineId = await readSeededWorkspaceMachineId(parentChatroomId);
  await expect(
    t.query(api.daemon.machineCommandInbox.list, { sessionId, machineId })
  ).resolves.toEqual([]);
});

test('re-seeding replaces the seeded machine rows and keeps them owned', async () => {
  vi.stubEnv('E2E_SEEDING_ENABLED', 'true');
  const { sessionId, userId } = await createTestSession(
    `e2e-seed-ephemeral-reset-${Math.random().toString(36).slice(2)}`
  );
  const parentChatroomId = await createDuoTeamChatroom(sessionId);

  const seed = () =>
    t.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
      sessionId,
      parentChatroomId,
      eligibility: 'eligible',
      children: [{ phase: 'ready', name: 'Ready child' }],
    });
  const seededMachines = async () =>
    (
      await t.run((ctx) =>
        ctx.db
          .query('chatroom_machines')
          .withIndex('by_userId', (q) => q.eq('userId', userId))
          .collect()
      )
    ).filter((row) => row.machineId.startsWith('e2e-ephemeral-'));

  await seed();
  const first = await seededMachines();
  // One ownership row for the parent workspace. A child uses the source machine.
  expect(first).toHaveLength(1);
  for (const row of first) expect(row.userId).toBe(userId);

  await seed();
  const second = await seededMachines();
  expect(second).toHaveLength(1);
  const firstIds = new Set(first.map((row) => row.machineId));
  for (const row of second) {
    expect(firstIds.has(row.machineId)).toBe(false);
    expect(row.userId).toBe(userId);
  }
});

test('re-seeding keeps a machine row outside the seeded prefix', async () => {
  vi.stubEnv('E2E_SEEDING_ENABLED', 'true');
  const { sessionId, userId } = await createTestSession(
    `e2e-seed-ephemeral-real-machine-${Math.random().toString(36).slice(2)}`
  );
  const parentChatroomId = await createDuoTeamChatroom(sessionId);
  const realMachineId = 'real-machine-1';
  const seed = () =>
    t.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
      sessionId,
      parentChatroomId,
      eligibility: 'eligible',
    });

  await seed();
  // A real machine is outside the seed's prefix. Its workspace makes the reseed
  // visit the id, so an unguarded delete would remove the row.
  await t.run(async (ctx) => {
    await ctx.db.insert('chatroom_machines', {
      machineId: realMachineId,
      userId,
      hostname: 'real-host',
      os: 'linux',
      registeredAt: Date.now(),
    });
    await ctx.db.insert('chatroom_workspaces', {
      chatroomId: parentChatroomId,
      machineId: realMachineId,
      workingDir: '/tmp/real-workspace',
      hostname: 'real-host',
      registeredAt: Date.now(),
      registeredBy: 'user',
    });
  });

  await seed();

  const realMachine = await t.run((ctx) =>
    ctx.db
      .query('chatroom_machines')
      .withIndex('by_machineId', (q) => q.eq('machineId', realMachineId))
      .first()
  );
  expect(realMachine).toMatchObject({ machineId: realMachineId, userId });
});

test('the seeded starting child survives the start sweep', async () => {
  vi.stubEnv('E2E_SEEDING_ENABLED', 'true');
  const { sessionId } = await createTestSession(
    `e2e-seed-ephemeral-starting-${Math.random().toString(36).slice(2)}`
  );
  const parentChatroomId = await createDuoTeamChatroom(sessionId);
  await t.mutation(api.e2e.seedEphemeralChatroomSurfaces, {
    sessionId,
    parentChatroomId,
    children: [{ phase: 'starting', name: 'Starting child' }],
  });

  // The sweep fails any running request whose deadlines are due. A seeded
  // request without deadlines sits in the index as an undefined entry, which
  // every `lte` bound matches, so it would fail at register-daemon at once.
  await t.mutation(internal.ephemeralStarts.sweep, {});

  const children = await t.query(api.chatrooms.listEphemeralChildren, {
    sessionId,
    parentChatroomId,
  });
  expect(children).toHaveLength(1);
  expect(children[0]?.phase).toBe('starting');
  expect(children[0]?.errorCategory).toBeUndefined();
});
