/**
 * Ephemeral chatrooms — the backend contract (slice 5).
 *
 * Covers the type and listing rule, the eligibility rule, create idempotency
 * and parent validation, the parent query's derived phase, retry, the targeted
 * claim, the two workspace categories, and the backlog redirect.
 *
 * Delete lives in `chatrooms.ephemeralDelete.spec.ts`.
 */
import type { SessionId } from 'convex-helpers/server/sessions';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { t } from '../test.setup';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { EPHEMERAL_SETUP_PHASES, deriveEphemeralPhase } from '../src/domain/entities/chatroom';
import {
  EPHEMERAL_CREDENTIAL_WARNINGS,
  EPHEMERAL_START_STEPS,
  EPHEMERAL_START_RETENTION_MS,
} from '../src/domain/entities/ephemeral-start';
import { getActiveStandingInstructions } from '../src/domain/entities/standing-instructions';
import { upsertActiveTeamStructure } from '../src/domain/usecase/team/active-team-structure';
import { createTestSession } from '../tests/helpers/machine-credentials';

const T0 = 1_800_000_000_000;

type ChatroomId = Id<'chatroom_rooms'>;
type SetupRow = Doc<'chatroom_ephemeralSetups'>;

interface Owner {
  sessionId: SessionId;
  userId: Id<'users'>;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
});

function at(offsetMs: number): void {
  vi.setSystemTime(T0 + offsetMs);
}

async function owner(label: string): Promise<Owner> {
  const { sessionId, userId } = await createTestSession(label);
  return { sessionId, userId };
}

async function seedRoom(
  userId: Id<'users'>,
  name: string,
  type?: 'main' | 'ephemeral'
): Promise<ChatroomId> {
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_rooms', {
      status: 'active',
      ownerId: userId,
      name,
      ...(type === undefined ? {} : { type }),
    })
  );
}

async function seedBacklogItem(
  session: Owner,
  chatroomId: ChatroomId
): Promise<Id<'chatroom_backlog'>> {
  return await t.mutation(api.backlog.createBacklogItem, {
    sessionId: session.sessionId,
    chatroomId,
    content: 'Run this item',
    createdBy: 'user',
  });
}

/** A stored child row with no setup, request or unread row. */
async function seedChild(
  userId: Id<'users'>,
  parentChatroomId: ChatroomId,
  name: string
): Promise<ChatroomId> {
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_rooms', {
      status: 'active',
      ownerId: userId,
      name,
      type: 'ephemeral',
      parentChatroomId,
    })
  );
}

async function seedMachine(machineId: string, userId: Id<'users'>): Promise<void> {
  await t.run((ctx) =>
    ctx.db.insert('chatroom_machines', {
      machineId,
      userId,
      hostname: 'proof-host',
      os: 'darwin',
      registeredAt: T0,
    })
  );
}

async function seedWorkspace(
  chatroomId: ChatroomId,
  machineId: string,
  workingDir = '/Users/proof/repo'
): Promise<Id<'chatroom_workspaces'>> {
  const workspaceId = await t.run((ctx) =>
    ctx.db.insert('chatroom_workspaces', {
      chatroomId,
      machineId,
      workingDir,
      hostname: 'proof-host',
      registeredAt: T0,
      registeredBy: 'user',
    })
  );
  await t.run((ctx) =>
    ctx.db.insert('chatroom_primaryWorkspaces', {
      chatroomId,
      workspaceId,
      updatedAt: T0,
    })
  );
  return workspaceId;
}

async function seedHeadRow(input: {
  machineId: string;
  workingDir: string;
  status?: 'available' | 'not_found' | 'error';
  branch?: string;
  rememberedBranch?: string;
  defaultBranch?: string;
}): Promise<void> {
  await t.run((ctx) =>
    ctx.db.insert('chatroom_workspaceGitHead', {
      machineId: input.machineId,
      workingDir: input.workingDir,
      status: input.status ?? 'available',
      ...(input.branch === undefined ? {} : { branch: input.branch }),
      ...(input.rememberedBranch === undefined ? {} : { rememberedBranch: input.rememberedBranch }),
      ...(input.defaultBranch === undefined ? {} : { defaultBranch: input.defaultBranch }),
      updatedAt: T0,
    })
  );
}

/** An active workspace row with no primary selection row. */
async function seedUnselectedWorkspace(
  chatroomId: ChatroomId,
  machineId: string,
  workingDir: string
): Promise<Id<'chatroom_workspaces'>> {
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_workspaces', {
      chatroomId,
      machineId,
      workingDir,
      hostname: 'proof-host',
      registeredAt: T0,
      registeredBy: 'user',
    })
  );
}

/** The same child view through both child queries. */
async function readChildFromBothQueries(
  session: Owner,
  parentChatroomId: ChatroomId,
  childId: ChatroomId
) {
  const perParent = await t.query(api.chatrooms.listEphemeralChildren, {
    sessionId: session.sessionId,
    parentChatroomId,
  });
  const owned = await t.query(api.chatrooms.listOwnedEphemeralChildren, {
    sessionId: session.sessionId,
  });
  return {
    perParent: perParent.find((child) => child.chatroomId === childId),
    owned: owned.find((child) => child.chatroomId === childId),
  };
}

async function seedHost(
  userId: Id<'users'>,
  input: { hostId?: string; servedMachineId?: string; lastSeenAt?: number } = {}
): Promise<void> {
  await t.run((ctx) =>
    ctx.db.insert('chatroom_fleetHosts', {
      userId,
      fleetHostId: input.hostId ?? 'host-a',
      hostName: input.hostId ?? 'host-a',
      servedMachineId: input.servedMachineId ?? 'machine-parent',
      lastSeenAt: input.lastSeenAt ?? T0,
      createdAt: T0,
    })
  );
}

/** A parent with one workspace and a fresh host bound to it. */
async function seedEligibleParent(
  session: Owner,
  label: string
): Promise<{ parentId: ChatroomId; machineId: string; hostId: string }> {
  const parentId = await seedRoom(session.userId, label, 'main');
  const machineId = `machine-${label}`;
  const hostId = `host-${label}`;
  await seedMachine(machineId, session.userId);
  await seedWorkspace(parentId, machineId);
  await seedHost(session.userId, { hostId, servedMachineId: machineId });
  return { parentId, machineId, hostId };
}

async function setupFor(chatroomId: ChatroomId): Promise<SetupRow | null> {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_ephemeralSetups')
      .withIndex('by_chatroomId', (q) => q.eq('chatroomId', chatroomId))
      .first()
  );
}

async function workspacesFor(chatroomId: ChatroomId): Promise<Doc<'chatroom_workspaces'>[]> {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_workspaces')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
}

async function primaryFor(
  chatroomId: ChatroomId
): Promise<Doc<'chatroom_primaryWorkspaces'> | null> {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_primaryWorkspaces')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .first()
  );
}

/** The single fresh host a fixture seeded for this owner. */
async function onlyHostId(session: Owner): Promise<string> {
  const hosts = await t.run((ctx) =>
    ctx.db
      .query('chatroom_fleetHosts')
      .withIndex('by_userId_fleetHostId', (q) => q.eq('userId', session.userId))
      .collect()
  );
  expect(hosts).toHaveLength(1);
  return hosts[0]!.fleetHostId;
}

async function patchHost(
  userId: Id<'users'>,
  hostId: string,
  fields: Partial<Pick<Doc<'chatroom_fleetHosts'>, 'servedMachineId' | 'lastSeenAt'>>
): Promise<void> {
  const host = await t.run((ctx) =>
    ctx.db
      .query('chatroom_fleetHosts')
      .withIndex('by_userId_fleetHostId', (q) => q.eq('userId', userId).eq('fleetHostId', hostId))
      .first()
  );
  if (host === null) throw new Error(`Host ${hostId} not found`);
  await t.run((ctx) => ctx.db.patch('chatroom_fleetHosts', host._id, fields));
}

/** Row counts for the tables a refused create must leave untouched. */
async function rowCounts(): Promise<{
  rooms: number;
  setups: number;
  requests: number;
  teams: number;
  workspaces: number;
  selections: number;
}> {
  return await t.run(async (ctx) => ({
    rooms: (await ctx.db.query('chatroom_rooms').collect()).length,
    setups: (await ctx.db.query('chatroom_ephemeralSetups').collect()).length,
    requests: (await ctx.db.query('chatroom_ephemeralStartRequests').collect()).length,
    teams: (await ctx.db.query('chatroom_activeTeamStructures').collect()).length,
    workspaces: (await ctx.db.query('chatroom_workspaces').collect()).length,
    selections: (await ctx.db.query('chatroom_agentModelPresetSelections').collect()).length,
  }));
}

/** The active team assignment row for one chatroom, if present. */
async function teamAssignmentFor(
  chatroomId: ChatroomId
): Promise<Doc<'chatroom_activeTeamStructures'> | null> {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_activeTeamStructures')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .first()
  );
}

/** The preset selection rows for one chatroom. */
async function selectionsFor(
  chatroomId: ChatroomId
): Promise<Doc<'chatroom_agentModelPresetSelections'>[]> {
  return await t.run((ctx) =>
    ctx.db
      .query('chatroom_agentModelPresetSelections')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
}

async function seedPreset(
  session: Owner,
  machineId: string,
  name: string,
  teamId = 'duo'
): Promise<Id<'chatroom_agentModelPresets'>> {
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_agentModelPresets', {
      userId: session.userId,
      machineId,
      teamId,
      name,
      nameKey: name.trim().toLowerCase(),
      entries: [{ role: 'planner', agentHarness: 'opencode-sdk', model: 'preset-model' }],
      createdAt: T0,
      updatedAt: T0,
    })
  );
}

async function setSelection(
  chatroomId: ChatroomId,
  userId: Id<'users'>,
  presetId: Id<'chatroom_agentModelPresets'>
): Promise<void> {
  await t.run((ctx) =>
    ctx.db.insert('chatroom_agentModelPresetSelections', {
      chatroomId,
      userId,
      presetId,
      updatedAt: T0 - 1_000,
    })
  );
}

async function repointSelection(
  chatroomId: ChatroomId,
  presetId: Id<'chatroom_agentModelPresets'>
): Promise<void> {
  const rows = await selectionsFor(chatroomId);
  expect(rows).toHaveLength(1);
  await t.run((ctx) =>
    ctx.db.patch('chatroom_agentModelPresetSelections', rows[0]!._id, {
      presetId,
      updatedAt: T0 + 1_000,
    })
  );
}

async function createChild(
  session: Owner,
  parentId: ChatroomId,
  key: string
): Promise<{ chatroomId: ChatroomId; startRequestId: Id<'chatroom_ephemeralStartRequests'> }> {
  return await t.mutation(api.chatrooms.createEphemeralChatroom, {
    sessionId: session.sessionId,
    parentChatroomId: parentId,
    idempotencyKey: key,
  });
}

/** Gives a room an active team, as the main create path and the switch flow do. */
async function assignTeam(
  chatroomId: ChatroomId,
  userId: Id<'users'>,
  teamStructureId: string
): Promise<void> {
  await t.run((ctx) =>
    upsertActiveTeamStructure(ctx, { chatroomId, teamStructureId, updatedBy: userId, now: T0 })
  );
}

async function claim(
  session: Owner,
  hostId?: string
): Promise<{
  requestId: Id<'chatroom_ephemeralStartRequests'>;
  attemptCount: number;
  setup?: { chatroomId: string; sourceMachineId: string; sourceWorkingDir: string };
} | null> {
  const resolvedHostId = hostId ?? (await onlyHostId(session));
  const presence = await t.run((ctx) =>
    ctx.db
      .query('chatroom_fleetHosts')
      .withIndex('by_userId_fleetHostId', (q) =>
        q.eq('userId', session.userId).eq('fleetHostId', resolvedHostId)
      )
      .first()
  );
  return await t.mutation(api.ephemeralStarts.claimNext, {
    sessionId: session.sessionId,
    hostId: resolvedHostId,
    hostName: `${resolvedHostId}-name`,
    servedMachineId: presence?.servedMachineId ?? null,
  });
}

async function completeReady(
  session: Owner,
  requestId: Id<'chatroom_ephemeralStartRequests'>
): Promise<void> {
  for (const step of EPHEMERAL_START_STEPS.slice(1)) {
    await t.mutation(api.ephemeralStarts.reportStep, {
      sessionId: session.sessionId,
      requestId,
      step,
      state: 'succeeded',
    });
  }
  await t.mutation(api.ephemeralStarts.complete, {
    sessionId: session.sessionId,
    requestId,
    status: 'ready',
  });
}

// ─── Type and listing ───────────────────────────────────────────────────────

describe('chatroom type and listing', () => {
  test('a new main chatroom writes an explicit type and a legacy row reads main', async () => {
    const session = await owner('type-writes');
    const created = await t.mutation(api.chatrooms.create, { sessionId: session.sessionId });
    const row = await t.run((ctx) => ctx.db.get('chatroom_rooms', created));
    expect(row?.type).toBe('main');

    const legacyId = await seedRoom(session.userId, 'legacy-row');
    const listing = await t.query(api.chatrooms.listByUser, { sessionId: session.sessionId });
    expect(listing.map((room) => room._id)).toContain(legacyId);
    const legacy = listing.find((room) => room._id === legacyId);
    expect(legacy?.type).toBe('main');
  });

  test('the listing returns main chatrooms only and every item carries a type', async () => {
    const session = await owner('listing-main-only');
    const parentId = await seedRoom(session.userId, 'main-parent', 'main');
    const childId = await seedRoom(session.userId, 'child', 'ephemeral');

    const listing = await t.query(api.chatrooms.listByUser, { sessionId: session.sessionId });
    expect(listing.map((room) => room._id)).toEqual([parentId]);
    expect(listing[0]?.type).toBe('main');

    const withStatus = await t.query(api.chatrooms.listByUserWithStatus, {
      sessionId: session.sessionId,
    });
    expect(withStatus.map((room) => room._id)).toEqual([parentId]);
    expect(withStatus[0]?.type).toBe('main');
    expect(withStatus.map((room) => room._id)).not.toContain(childId);
  });

  test('a parent query returns its children newest first and an empty parent returns []', async () => {
    const session = await owner('parent-query');
    const parentId = await seedRoom(session.userId, 'parent', 'main');
    const emptyId = await seedRoom(session.userId, 'empty-parent', 'main');
    expect(
      await t.query(api.chatrooms.listEphemeralChildren, {
        sessionId: session.sessionId,
        parentChatroomId: emptyId,
      })
    ).toEqual([]);

    await t.run((ctx) =>
      ctx.db.insert('chatroom_rooms', {
        status: 'active',
        ownerId: session.userId,
        name: 'first',
        type: 'ephemeral',
        parentChatroomId: parentId,
      })
    );
    at(1);
    await t.run((ctx) =>
      ctx.db.insert('chatroom_rooms', {
        status: 'active',
        ownerId: session.userId,
        name: 'second',
        type: 'ephemeral',
        parentChatroomId: parentId,
      })
    );

    const children = await t.query(api.chatrooms.listEphemeralChildren, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
    });
    expect(children.map((child) => child.name)).toEqual(['second', 'first']);
    expect(children.every((child) => child.type === 'ephemeral')).toBe(true);
    expect(children.every((child) => child.missingParent === false)).toBe(true);
  });

  test('the owner-wide child read returns exactly the caller children and the main listing stays main-only', async () => {
    const session = await owner('bulk-children');
    const other = await owner('bulk-children-other');
    const p1 = await seedRoom(session.userId, 'parent-1', 'main');
    const p2 = await seedRoom(session.userId, 'parent-2', 'main');
    const foreignParent = await seedRoom(other.userId, 'foreign-parent', 'main');

    at(1);
    const c1 = await seedChild(session.userId, p1, 'child-1');
    at(2);
    const c2 = await seedChild(session.userId, p1, 'child-2');
    at(3);
    const c3 = await seedChild(session.userId, p2, 'child-3');
    at(4);
    const foreignChild = await seedChild(other.userId, foreignParent, 'foreign-child');

    const listed = await t.query(api.chatrooms.listOwnedEphemeralChildren, {
      sessionId: session.sessionId,
    });
    expect(listed.map((child) => child.chatroomId)).toEqual([c3, c2, c1]);
    expect(listed.map((child) => child.parentChatroomId)).toEqual([p2, p1, p1]);
    expect(listed.every((child) => child.type === 'ephemeral')).toBe(true);
    expect(listed.map((child) => child.chatroomId)).not.toContain(foreignChild);

    const mainListing = await t.query(api.chatrooms.listByUser, { sessionId: session.sessionId });
    expect(mainListing.map((room) => room._id)).toEqual(expect.arrayContaining([p1, p2]));
    expect(mainListing.map((room) => room._id)).not.toContain(c1);

    const withStatus = await t.query(api.chatrooms.listByUserWithStatus, {
      sessionId: session.sessionId,
    });
    expect(withStatus.map((room) => room._id)).not.toContain(c1);

    expect(
      await t.query(api.chatrooms.listOwnedEphemeralChildren, {
        sessionId: 'missing-session' as SessionId,
      })
    ).toEqual([]);
  });

  test('the owner-wide child read carries phase, completed, unread and missing parent', async () => {
    const session = await owner('bulk-child-fields');
    const { parentId } = await seedEligibleParent(session, 'bulk-fields');

    // One real child reaches `ready`: claim, copy, then complete.
    const created = await createChild(session, parentId, 'bulk-fields-child');
    await claim(session);
    await t.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
      sessionId: session.sessionId,
      chatroomId: created.chatroomId,
      workingDir: '/Users/proof/.chatroom/fleets/hash/workspaces/bulk',
    });
    await completeReady(session, created.startRequestId);

    const completedId = await seedChild(session.userId, parentId, 'completed');
    const unreadId = await seedChild(session.userId, parentId, 'unread');
    await t.run((ctx) => ctx.db.patch('chatroom_rooms', completedId, { status: 'completed' }));
    await t.mutation(api.chatrooms.markAsUnread, {
      sessionId: session.sessionId,
      chatroomId: unreadId,
    });

    const before = await t.query(api.chatrooms.listOwnedEphemeralChildren, {
      sessionId: session.sessionId,
    });
    expect(before.find((child) => child.chatroomId === created.chatroomId)?.phase).toBe('ready');
    expect(before.find((child) => child.chatroomId === completedId)?.completed).toBe(true);
    expect(before.find((child) => child.chatroomId === completedId)?.archived).toBe(true);
    expect(before.find((child) => child.chatroomId === unreadId)?.hasUnread).toBe(true);
    expect(before.every((child) => child.missingParent === false)).toBe(true);

    // The same child reads the same facts through both child queries.
    const perParent = await t.query(api.chatrooms.listEphemeralChildren, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
    });
    const listedById = new Map(before.map((child) => [child.chatroomId, child]));
    for (const child of perParent) {
      const listedChild = listedById.get(child.chatroomId);
      expect(listedChild).toBeDefined();
      const { parentChatroomId: _parentChatroomId, ...childView } = listedChild!;
      expect(childView).toEqual(child);
    }

    await t.run((ctx) => ctx.db.delete('chatroom_rooms', parentId));
    const after = await t.query(api.chatrooms.listOwnedEphemeralChildren, {
      sessionId: session.sessionId,
    });
    expect(after).toHaveLength(3);
    expect(after.every((child) => child.missingParent)).toBe(true);
    expect(after.map((child) => child.parentChatroomId)).toEqual([parentId, parentId, parentId]);
  });
});

// ─── Branch projection ──────────────────────────────────────────────────────

describe('ephemeral child branch projection', () => {
  test('both child queries return the live branch of the child primary workspace', async () => {
    const session = await owner('branch-live');
    const { parentId } = await seedEligibleParent(session, 'branch-live');
    const childId = await seedChild(session.userId, parentId, 'child-branch');
    await seedMachine('machine-child-live', session.userId);
    await seedWorkspace(childId, 'machine-child-live', '/child/live/repo');
    await seedHeadRow({
      machineId: 'machine-child-live',
      workingDir: '/child/live/repo',
      branch: 'feat/invoices',
    });

    const { perParent, owned } = await readChildFromBothQueries(session, parentId, childId);
    expect(perParent?.branch).toBe('feat/invoices');
    expect(owned?.branch).toBe('feat/invoices');
    if (owned === undefined) throw new Error('missing owned child');
    const { parentChatroomId: _parentChatroomId, ...childView } = owned;
    expect(childView).toEqual(perParent);
  });

  test('the branch updates after the head row changes through patchWorkspaceGitState', async () => {
    const session = await owner('branch-patch');
    const { parentId } = await seedEligibleParent(session, 'branch-patch');
    const childId = await seedChild(session.userId, parentId, 'child-patch');
    await seedMachine('machine-child-patch', session.userId);
    await seedWorkspace(childId, 'machine-child-patch', '/child/patch/repo');
    await seedHeadRow({
      machineId: 'machine-child-patch',
      workingDir: '/child/patch/repo',
      branch: 'feat/invoices',
    });

    const before = await readChildFromBothQueries(session, parentId, childId);
    expect(before.perParent?.branch).toBe('feat/invoices');
    expect(before.owned?.branch).toBe('feat/invoices');

    const result = await t.mutation(api.workspaces.patchWorkspaceGitState, {
      sessionId: session.sessionId,
      machineId: 'machine-child-patch',
      workingDir: '/child/patch/repo',
      unit: { kind: 'head', status: 'available', branch: 'feat/late' },
    });
    expect(result).toEqual({ applied: true });

    const after = await readChildFromBothQueries(session, parentId, childId);
    expect(after.perParent?.branch).toBe('feat/late');
    expect(after.owned?.branch).toBe('feat/late');
  });

  test('both queries omit branch when the head row is absent, unavailable or blank', async () => {
    const session = await owner('branch-absent');
    const { parentId } = await seedEligibleParent(session, 'branch-absent');
    const childId = await seedChild(session.userId, parentId, 'child-absent');
    await seedMachine('machine-child-absent', session.userId);
    await seedWorkspace(childId, 'machine-child-absent', '/child/absent/repo');

    const absent = await readChildFromBothQueries(session, parentId, childId);
    expect(absent.perParent).not.toHaveProperty('branch');
    expect(absent.owned).not.toHaveProperty('branch');

    await seedHeadRow({
      machineId: 'machine-child-absent',
      workingDir: '/child/absent/repo',
      status: 'not_found',
    });
    const notFound = await readChildFromBothQueries(session, parentId, childId);
    expect(notFound.perParent).not.toHaveProperty('branch');
    expect(notFound.owned).not.toHaveProperty('branch');

    await t.mutation(api.workspaces.patchWorkspaceGitState, {
      sessionId: session.sessionId,
      machineId: 'machine-child-absent',
      workingDir: '/child/absent/repo',
      unit: { kind: 'head', status: 'error', errorMessage: 'boom' },
    });
    const errored = await readChildFromBothQueries(session, parentId, childId);
    expect(errored.perParent).not.toHaveProperty('branch');
    expect(errored.owned).not.toHaveProperty('branch');

    for (const blank of ['', '   ']) {
      await t.mutation(api.workspaces.patchWorkspaceGitState, {
        sessionId: session.sessionId,
        machineId: 'machine-child-absent',
        workingDir: '/child/absent/repo',
        unit: { kind: 'head', status: 'available', branch: blank },
      });
      const result = await readChildFromBothQueries(session, parentId, childId);
      expect(result.perParent).not.toHaveProperty('branch');
      expect(result.owned).not.toHaveProperty('branch');
    }
  });

  test('a child with no workspace returns no branch even when its parent has a branch', async () => {
    const session = await owner('branch-parent-only');
    const { parentId, machineId } = await seedEligibleParent(session, 'branch-parent-only');
    await seedHeadRow({
      machineId,
      workingDir: '/Users/proof/repo',
      branch: 'parent-branch',
    });
    const childId = await seedChild(session.userId, parentId, 'child-no-workspace');

    const child = await readChildFromBothQueries(session, parentId, childId);
    expect(child.perParent).not.toHaveProperty('branch');
    expect(child.owned).not.toHaveProperty('branch');
  });

  test('two active workspaces use the primary selection and one unselected workspace still resolves', async () => {
    const session = await owner('branch-primary');
    const { parentId } = await seedEligibleParent(session, 'branch-primary');

    const selectedChild = await seedChild(session.userId, parentId, 'child-primary');
    await seedWorkspace(selectedChild, 'machine-chosen', '/child/chosen/repo');
    await seedUnselectedWorkspace(selectedChild, 'machine-other', '/child/other/repo');
    await seedHeadRow({
      machineId: 'machine-chosen',
      workingDir: '/child/chosen/repo',
      branch: 'feat/chosen',
    });
    await seedHeadRow({
      machineId: 'machine-other',
      workingDir: '/child/other/repo',
      branch: 'feat/other',
    });

    const selected = await readChildFromBothQueries(session, parentId, selectedChild);
    expect(selected.perParent?.branch).toBe('feat/chosen');
    expect(selected.owned?.branch).toBe('feat/chosen');

    const unselectedChild = await seedChild(session.userId, parentId, 'child-unselected');
    await seedUnselectedWorkspace(unselectedChild, 'machine-fallback', '/child/fallback/repo');
    await seedHeadRow({
      machineId: 'machine-fallback',
      workingDir: '/child/fallback/repo',
      branch: 'feat/fallback',
    });

    const fallback = await readChildFromBothQueries(session, parentId, unselectedChild);
    expect(fallback.perParent?.branch).toBe('feat/fallback');
    expect(fallback.owned?.branch).toBe('feat/fallback');
  });

  test('a detached head returns the raw HEAD branch', async () => {
    const session = await owner('branch-detached');
    const { parentId } = await seedEligibleParent(session, 'branch-detached');
    const childId = await seedChild(session.userId, parentId, 'child-detached');
    await seedWorkspace(childId, 'machine-detached', '/child/detached/repo');
    await seedHeadRow({
      machineId: 'machine-detached',
      workingDir: '/child/detached/repo',
      branch: 'HEAD',
    });

    const child = await readChildFromBothQueries(session, parentId, childId);
    expect(child.perParent?.branch).toBe('HEAD');
    expect(child.owned?.branch).toBe('HEAD');
  });

  test('both child queries return rememberedBranch and defaultBranch and update after a head write', async () => {
    const session = await owner('branch-memory');
    const { parentId } = await seedEligibleParent(session, 'branch-memory');
    const childId = await seedChild(session.userId, parentId, 'child-memory');
    await seedMachine('machine-child-memory', session.userId);
    await seedWorkspace(childId, 'machine-child-memory', '/child/memory/repo');
    await seedHeadRow({
      machineId: 'machine-child-memory',
      workingDir: '/child/memory/repo',
      branch: 'feat/invoices',
    });

    const before = await readChildFromBothQueries(session, parentId, childId);
    expect(before.perParent).not.toHaveProperty('rememberedBranch');
    expect(before.owned).not.toHaveProperty('defaultBranch');

    const result = await t.mutation(api.workspaces.patchWorkspaceGitState, {
      sessionId: session.sessionId,
      machineId: 'machine-child-memory',
      workingDir: '/child/memory/repo',
      unit: {
        kind: 'head',
        status: 'available',
        branch: 'main',
        defaultBranch: 'main',
      },
    });
    expect(result).toEqual({ applied: true });

    const after = await readChildFromBothQueries(session, parentId, childId);
    for (const row of [after.perParent, after.owned]) {
      expect(row).toMatchObject({
        branch: 'main',
        rememberedBranch: 'feat/invoices',
        defaultBranch: 'main',
      });
    }
  });

  test('both child queries omit rememberedBranch and defaultBranch when unknown or blank', async () => {
    const session = await owner('branch-memory-absent');
    const { parentId } = await seedEligibleParent(session, 'branch-memory-absent');
    const childId = await seedChild(session.userId, parentId, 'child-memory-absent');
    await seedWorkspace(childId, 'machine-memory-absent', '/child/memory-absent/repo');
    await seedHeadRow({
      machineId: 'machine-memory-absent',
      workingDir: '/child/memory-absent/repo',
      branch: 'main',
    });

    const absent = await readChildFromBothQueries(session, parentId, childId);
    for (const row of [absent.perParent, absent.owned]) {
      expect(row).not.toHaveProperty('rememberedBranch');
      expect(row).not.toHaveProperty('defaultBranch');
    }

    await t.run((ctx) =>
      ctx.db.insert('chatroom_workspaceGitHead', {
        machineId: 'machine-memory-blank',
        workingDir: '/child/memory-blank/repo',
        status: 'available',
        branch: 'main',
        rememberedBranch: '   ',
        defaultBranch: '   ',
        updatedAt: T0,
      })
    );
    const blankChild = await seedChild(session.userId, parentId, 'child-memory-blank');
    await seedWorkspace(blankChild, 'machine-memory-blank', '/child/memory-blank/repo');

    const blank = await readChildFromBothQueries(session, parentId, blankChild);
    for (const row of [blank.perParent, blank.owned]) {
      expect(row).toMatchObject({ branch: 'main' });
      expect(row).not.toHaveProperty('rememberedBranch');
      expect(row).not.toHaveProperty('defaultBranch');
    }
  });
});

// ─── Eligibility ────────────────────────────────────────────────────────────

describe('getEphemeralEligibility', () => {
  test('returns not-main for a missing or foreign chatroom', async () => {
    const session = await owner('eligibility-parent');
    const other = await owner('eligibility-other');
    const foreignId = await seedRoom(other.userId, 'foreign', 'main');

    const staleId = await seedRoom(session.userId, 'eligibility-stale', 'main');
    await t.run((ctx) => ctx.db.delete('chatroom_rooms', staleId));
    for (const parentChatroomId of [staleId, foreignId]) {
      const result = await t.query(api.chatrooms.getEphemeralEligibility, {
        sessionId: session.sessionId,
        parentChatroomId,
      });
      expect(result).toEqual({ eligible: false, reason: 'not-main', parentChatroomId });
    }
  });

  test('resolves an owned ephemeral chatroom to its main parent', async () => {
    const session = await owner('eligibility-child');
    const { parentId, machineId, hostId } = await seedEligibleParent(session, 'eligibility-child');
    const childId = await seedChild(session.userId, parentId, 'eligibility-child-row');

    expect(
      await t.query(api.chatrooms.getEphemeralEligibility, {
        sessionId: session.sessionId,
        parentChatroomId: childId,
      })
    ).toEqual({
      eligible: true,
      parentChatroomId: parentId,
      targetHostId: hostId,
      sourceMachineId: machineId,
      sourceWorkingDir: '/Users/proof/repo',
    });
  });

  test('returns not-main for an orphan ephemeral chatroom', async () => {
    const session = await owner('eligibility-orphan');
    const other = await owner('eligibility-orphan-other');

    const deletedParentId = await seedRoom(session.userId, 'deleted-parent', 'main');
    const deletedParentChild = await seedChild(
      session.userId,
      deletedParentId,
      'deleted-parent child'
    );
    await t.run((ctx) => ctx.db.delete('chatroom_rooms', deletedParentId));

    const foreignParentId = await seedRoom(other.userId, 'foreign-parent', 'main');
    const foreignParentChild = await seedChild(
      session.userId,
      foreignParentId,
      'foreign-parent child'
    );

    const parentlessChild = await t.run((ctx) =>
      ctx.db.insert('chatroom_rooms', {
        status: 'active',
        ownerId: session.userId,
        name: 'parentless child',
        type: 'ephemeral',
      })
    );

    // Nesting stays one level, so a child whose stored parent is another
    // ephemeral row has no main parent.
    const nestedMain = await seedRoom(session.userId, 'nested-main', 'main');
    const nestedParent = await seedChild(session.userId, nestedMain, 'nested parent');
    const nestedChild = await seedChild(session.userId, nestedParent, 'nested child');

    for (const chatroomId of [
      deletedParentChild,
      foreignParentChild,
      parentlessChild,
      nestedChild,
    ]) {
      expect(
        await t.query(api.chatrooms.getEphemeralEligibility, {
          sessionId: session.sessionId,
          parentChatroomId: chatroomId,
        })
      ).toEqual({ eligible: false, reason: 'not-main', parentChatroomId: chatroomId });
    }
  });

  test('names the resolved main parent id for a child refusal', async () => {
    const session = await owner('eligibility-child-reasons');

    const noWorkspaceParent = await seedRoom(session.userId, 'child-no-workspace', 'main');
    const noWorkspaceChild = await seedChild(
      session.userId,
      noWorkspaceParent,
      'no-workspace child'
    );
    expect(
      await t.query(api.chatrooms.getEphemeralEligibility, {
        sessionId: session.sessionId,
        parentChatroomId: noWorkspaceChild,
      })
    ).toEqual({
      eligible: false,
      reason: 'workspace-missing',
      parentChatroomId: noWorkspaceParent,
    });

    const offline = await seedEligibleParent(session, 'child-offline');
    const offlineChild = await seedChild(session.userId, offline.parentId, 'offline child');
    await patchHost(session.userId, offline.hostId, { lastSeenAt: T0 - 60_000 });
    expect(
      await t.query(api.chatrooms.getEphemeralEligibility, {
        sessionId: session.sessionId,
        parentChatroomId: offlineChild,
      })
    ).toEqual({
      eligible: false,
      reason: 'host-offline',
      parentChatroomId: offline.parentId,
    });

    const unbound = await seedEligibleParent(session, 'child-unbound');
    const unboundChild = await seedChild(session.userId, unbound.parentId, 'unbound child');
    await patchHost(session.userId, unbound.hostId, {
      servedMachineId: 'another-machine',
      lastSeenAt: T0,
    });
    expect(
      await t.query(api.chatrooms.getEphemeralEligibility, {
        sessionId: session.sessionId,
        parentChatroomId: unboundChild,
      })
    ).toEqual({
      eligible: false,
      reason: 'host-unbound',
      parentChatroomId: unbound.parentId,
    });
  });

  test('reports workspace-missing, host-offline and host-unbound', async () => {
    const session = await owner('eligibility-reasons');

    const noWorkspace = await seedRoom(session.userId, 'no-workspace', 'main');
    expect(
      await t.query(api.chatrooms.getEphemeralEligibility, {
        sessionId: session.sessionId,
        parentChatroomId: noWorkspace,
      })
    ).toMatchObject({ reason: 'workspace-missing' });

    const offline = await seedEligibleParent(session, 'offline');
    const offlineHost = await t.run((ctx) =>
      ctx.db
        .query('chatroom_fleetHosts')
        .withIndex('by_userId_fleetHostId', (q) =>
          q.eq('userId', session.userId).eq('fleetHostId', offline.hostId)
        )
        .first()
    );
    await t.run((ctx) =>
      ctx.db.patch('chatroom_fleetHosts', offlineHost!._id, { lastSeenAt: T0 - 60_000 })
    );
    expect(
      await t.query(api.chatrooms.getEphemeralEligibility, {
        sessionId: session.sessionId,
        parentChatroomId: offline.parentId,
      })
    ).toMatchObject({ reason: 'host-offline' });

    const unbound = await seedEligibleParent(session, 'unbound');
    const unboundHost = await t.run((ctx) =>
      ctx.db
        .query('chatroom_fleetHosts')
        .withIndex('by_userId_fleetHostId', (q) =>
          q.eq('userId', session.userId).eq('fleetHostId', unbound.hostId)
        )
        .first()
    );
    await t.run((ctx) =>
      ctx.db.patch('chatroom_fleetHosts', unboundHost!._id, {
        servedMachineId: 'another-machine',
        lastSeenAt: T0,
      })
    );
    expect(
      await t.query(api.chatrooms.getEphemeralEligibility, {
        sessionId: session.sessionId,
        parentChatroomId: unbound.parentId,
      })
    ).toMatchObject({ reason: 'host-unbound' });
  });

  test('accepts a main parent with a fresh bound host and no Docker capability row', async () => {
    const session = await owner('eligibility-ok');
    const { parentId, machineId, hostId } = await seedEligibleParent(session, 'ok');
    expect(
      await t.query(api.chatrooms.getEphemeralEligibility, {
        sessionId: session.sessionId,
        parentChatroomId: parentId,
      })
    ).toEqual({
      eligible: true,
      parentChatroomId: parentId,
      targetHostId: hostId,
      sourceMachineId: machineId,
      sourceWorkingDir: '/Users/proof/repo',
    });
  });

  test('finds the caller host behind more than 50 fresher hosts of other owners', async () => {
    const session = await owner('eligibility-crowded');
    const other = await owner('eligibility-crowded-other');
    const { parentId, machineId, hostId } = await seedEligibleParent(session, 'crowded');

    await t.run(async (ctx) => {
      const callerHost = await ctx.db
        .query('chatroom_fleetHosts')
        .withIndex('by_userId_fleetHostId', (q) =>
          q.eq('userId', session.userId).eq('fleetHostId', hostId)
        )
        .first();
      await ctx.db.patch('chatroom_fleetHosts', callerHost!._id, { lastSeenAt: T0 - 1 });
      for (let index = 0; index < 60; index += 1) {
        await ctx.db.insert('chatroom_fleetHosts', {
          userId: other.userId,
          fleetHostId: `host-crowd-${index}`,
          hostName: `Host Crowd ${index}`,
          servedMachineId: 'machine-other',
          lastSeenAt: T0,
          createdAt: T0,
        });
      }
    });

    expect(
      await t.query(api.chatrooms.getEphemeralEligibility, {
        sessionId: session.sessionId,
        parentChatroomId: parentId,
      })
    ).toEqual({
      eligible: true,
      parentChatroomId: parentId,
      targetHostId: hostId,
      sourceMachineId: machineId,
      sourceWorkingDir: '/Users/proof/repo',
    });
  });

  test('reports host-offline for an owner with no hosts', async () => {
    const session = await owner('eligibility-no-hosts');
    const parentId = await seedRoom(session.userId, 'no-hosts', 'main');
    const machineId = 'machine-no-hosts';
    await seedMachine(machineId, session.userId);
    await seedWorkspace(parentId, machineId);

    expect(
      await t.query(api.chatrooms.getEphemeralEligibility, {
        sessionId: session.sessionId,
        parentChatroomId: parentId,
      })
    ).toMatchObject({ eligible: false, reason: 'host-offline' });
  });
});

// ─── Create, idempotency and retry ──────────────────────────────────────────

describe('createEphemeralChatroom', () => {
  test('writes the child, setup and targeted request in one call', async () => {
    const session = await owner('create-one');
    const { parentId, machineId } = await seedEligibleParent(session, 'create-one');

    const result = await createChild(session, parentId, 'key-1');
    const child = await t.run((ctx) => ctx.db.get('chatroom_rooms', result.chatroomId));
    expect(child).toMatchObject({
      type: 'ephemeral',
      parentChatroomId: parentId,
      ownerId: session.userId,
    });
    expect(child?.name).toContain('ephemeral');

    const setup = await setupFor(result.chatroomId);
    expect(setup).toMatchObject({
      parentChatroomId: parentId,
      userId: session.userId,
      idempotencyKey: 'key-1',
      startRequestId: result.startRequestId,
      sourceMachineId: machineId,
      sourceWorkingDir: '/Users/proof/repo',
    });

    const request = await t.run((ctx) =>
      ctx.db.get('chatroom_ephemeralStartRequests', result.startRequestId)
    );
    expect(request).toMatchObject({ status: 'queued', targetHostId: `host-${'create-one'}` });
  });

  test('the same key returns the same ids and creates nothing; a different key creates a second child', async () => {
    const session = await owner('create-keys');
    const { parentId } = await seedEligibleParent(session, 'create-keys');

    const first = await createChild(session, parentId, 'key-1');
    const repeated = await createChild(session, parentId, 'key-1');
    expect(repeated).toEqual(first);
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('chatroom_ephemeralSetups')
          .withIndex('by_userId_idempotencyKey', (q) => q.eq('userId', session.userId))
          .collect()
      )
    ).toHaveLength(1);

    at(1);
    const second = await createChild(session, parentId, 'key-2');
    expect(second.chatroomId).not.toBe(first.chatroomId);
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('chatroom_ephemeralSetups')
          .withIndex('by_userId_idempotencyKey', (q) => q.eq('userId', session.userId))
          .collect()
      )
    ).toHaveLength(2);
  });

  test('creates a sibling under the main parent when the caller addresses an owned ephemeral child', async () => {
    const session = await owner('create-sibling');
    const { parentId, machineId } = await seedEligibleParent(session, 'create-sibling');
    const existingChild = await seedChild(session.userId, parentId, 'existing child');
    // A workspace on the addressed child must never become the copy source.
    await seedWorkspace(existingChild, 'machine-child', '/child/repo');

    const result = await createChild(session, existingChild, 'key-sibling');

    const storedChild = await t.run((ctx) => ctx.db.get('chatroom_rooms', result.chatroomId));
    expect(storedChild).toMatchObject({ type: 'ephemeral', parentChatroomId: parentId });
    expect(storedChild?.name).toContain('create-sibling');
    expect(await setupFor(result.chatroomId)).toMatchObject({
      parentChatroomId: parentId,
      sourceMachineId: machineId,
      sourceWorkingDir: '/Users/proof/repo',
    });
    expect(await t.run((ctx) => ctx.db.get('chatroom_rooms', existingChild))).toMatchObject({
      type: 'ephemeral',
      parentChatroomId: parentId,
    });
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('chatroom_rooms')
          .withIndex('by_parentChatroomId', (q) => q.eq('parentChatroomId', existingChild))
          .collect()
      )
    ).toEqual([]);

    // A repeated key returns the stored ids, including when addressed by the child.
    expect(await createChild(session, existingChild, 'key-sibling')).toEqual(result);
  });

  test('rejects a missing or foreign chatroom and creates nothing', async () => {
    const session = await owner('create-reject');
    const other = await owner('create-reject-other');
    const foreignId = await seedRoom(other.userId, 'foreign', 'main');
    const staleId = await seedRoom(session.userId, 'deleted-parent', 'main');
    await t.run((ctx) => ctx.db.delete('chatroom_rooms', staleId));
    const before = await rowCounts();

    await expect(createChild(session, foreignId, 'reject-foreign')).rejects.toMatchObject({
      data: { code: 'ACCESS_DENIED' },
    });
    await expect(createChild(session, staleId, 'reject-stale')).rejects.toMatchObject({
      data: { code: 'CHATROOM_NOT_FOUND' },
    });

    expect(await rowCounts()).toEqual(before);
  });

  test('rejects an orphan ephemeral chatroom and creates nothing', async () => {
    const session = await owner('create-orphan');
    const other = await owner('create-orphan-other');

    const deletedParentId = await seedRoom(session.userId, 'orphan-deleted-parent', 'main');
    const deletedParentChild = await seedChild(
      session.userId,
      deletedParentId,
      'deleted-parent child'
    );
    await t.run((ctx) => ctx.db.delete('chatroom_rooms', deletedParentId));

    const foreignParentId = await seedRoom(other.userId, 'orphan-foreign-parent', 'main');
    const foreignParentChild = await seedChild(
      session.userId,
      foreignParentId,
      'foreign-parent child'
    );

    const parentlessChild = await t.run((ctx) =>
      ctx.db.insert('chatroom_rooms', {
        status: 'active',
        ownerId: session.userId,
        name: 'parentless child',
        type: 'ephemeral',
      })
    );

    // Nesting stays one level: a child of an ephemeral row is refused.
    const nestedMain = await seedRoom(session.userId, 'orphan-nested-main', 'main');
    const nestedParent = await seedChild(session.userId, nestedMain, 'nested parent');
    const nestedChild = await seedChild(session.userId, nestedParent, 'nested child');
    const before = await rowCounts();

    await expect(createChild(session, deletedParentChild, 'orphan-deleted')).rejects.toMatchObject({
      data: { code: 'CHATROOM_NOT_FOUND' },
    });
    await expect(createChild(session, foreignParentChild, 'orphan-foreign')).rejects.toMatchObject({
      data: { code: 'ACCESS_DENIED' },
    });
    await expect(createChild(session, parentlessChild, 'orphan-parentless')).rejects.toMatchObject({
      data: { code: 'VALIDATION_ERROR', fields: ['parentChatroomId'] },
    });
    await expect(createChild(session, nestedChild, 'orphan-nested')).rejects.toMatchObject({
      data: { code: 'VALIDATION_ERROR', fields: ['parentChatroomId'] },
    });

    expect(await rowCounts()).toEqual(before);
  });

  test('inherits team and standing instructions from the main parent when addressed by a child', async () => {
    const session = await owner('create-sibling-inherit');
    const { parentId } = await seedEligibleParent(session, 'create-sibling-inherit');
    await assignTeam(parentId, session.userId, 'duo@1');
    await t.run((ctx) =>
      ctx.db.patch('chatroom_rooms', parentId, {
        standingInstructions: 'Main parent instruction',
        standingInstructionsEnabled: true,
        standingInstructionsTitle: 'Main parent title',
      })
    );
    const existingChild = await seedChild(session.userId, parentId, 'existing child');
    await t.run((ctx) =>
      ctx.db.patch('chatroom_rooms', existingChild, {
        standingInstructions: 'Child instruction',
        standingInstructionsEnabled: true,
        standingInstructionsTitle: 'Child title',
      })
    );

    const result = await createChild(session, existingChild, 'key-sibling-inherit');

    expect(await t.run((ctx) => ctx.db.get('chatroom_rooms', result.chatroomId))).toMatchObject({
      type: 'ephemeral',
      parentChatroomId: parentId,
      standingInstructions: 'Main parent instruction',
      standingInstructionsEnabled: true,
      standingInstructionsTitle: 'Main parent title',
    });
    const assignment = await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', result.chatroomId))
        .first()
    );
    expect(assignment).toMatchObject({ teamStructureId: 'duo@1', updatedBy: session.userId });
  });

  test('writes the run item and its pending marker when asked', async () => {
    const session = await owner('create-run-item');
    const { parentId } = await seedEligibleParent(session, 'create-run-item');
    const itemId = await seedBacklogItem(session, parentId);

    const child = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'key-run-item',
      runBacklogItemId: itemId,
    });

    const setup = await setupFor(child.chatroomId);
    expect(setup).toMatchObject({
      runBacklogItemId: itemId,
      runRequestedAt: T0,
    });
    expect(setup.runDispatchedAt).toBeUndefined();
  });

  test('a repeated run create with one key leaves the marker unchanged', async () => {
    const session = await owner('create-run-repeat');
    const { parentId } = await seedEligibleParent(session, 'create-run-repeat');
    const itemId = await seedBacklogItem(session, parentId);

    const first = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'key-run-repeat',
      runBacklogItemId: itemId,
    });
    at(1_000);
    const repeated = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'key-run-repeat',
      runBacklogItemId: itemId,
    });

    expect(repeated).toEqual(first);
    expect(await setupFor(first.chatroomId)).toMatchObject({
      runBacklogItemId: itemId,
      runRequestedAt: T0,
    });
  });

  test('refuses a foreign, closed or deleted run item and writes no child', async () => {
    const session = await owner('create-run-refuse');
    const other = await owner('create-run-refuse-other');
    const { parentId } = await seedEligibleParent(session, 'create-run-refuse');
    const foreignParent = await seedRoom(other.userId, 'foreign-run-parent', 'main');
    const foreignItem = await seedBacklogItem(other, foreignParent);
    const closedItem = await seedBacklogItem(session, parentId);
    await t.mutation(api.backlog.closeBacklogItem, {
      sessionId: session.sessionId,
      chatroomId: parentId,
      itemId: closedItem,
      reason: 'test',
    });
    const deletedItem = await seedBacklogItem(session, parentId);
    await t.mutation(api.backlog.deleteBacklogItem, {
      sessionId: session.sessionId,
      chatroomId: parentId,
      itemId: deletedItem,
    });
    const missingItem = await seedBacklogItem(session, parentId);
    await t.run((ctx) => ctx.db.delete('chatroom_backlog', missingItem));
    const before = await t.run((ctx) =>
      ctx.db
        .query('chatroom_ephemeralSetups')
        .withIndex('by_userId_idempotencyKey', (q) => q.eq('userId', session.userId))
        .collect()
    );

    for (const [runBacklogItemId, code] of [
      [foreignItem, 'INVALID_ITEM'],
      [closedItem, 'INVALID_ITEM_STATUS'],
      [deletedItem, 'INVALID_ITEM_STATUS'],
      [missingItem, 'ITEM_NOT_FOUND'],
    ] as const) {
      await expect(
        t.mutation(api.chatrooms.createEphemeralChatroom, {
          sessionId: session.sessionId,
          parentChatroomId: parentId,
          idempotencyKey: `refuse-${String(runBacklogItemId)}`,
          runBacklogItemId,
        })
      ).rejects.toMatchObject({ data: { code } });
    }

    const after = await t.run((ctx) =>
      ctx.db
        .query('chatroom_ephemeralSetups')
        .withIndex('by_userId_idempotencyKey', (q) => q.eq('userId', session.userId))
        .collect()
    );
    expect(after).toHaveLength(before.length);
  });

  test('writes the first message with its pending marker when asked', async () => {
    const session = await owner('create-first-message');
    const { parentId } = await seedEligibleParent(session, 'create-first-message');

    const child = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'key-first-message',
      firstMessage: '  Review the diff  ',
    });

    const setup = await setupFor(child.chatroomId);
    expect(setup).toMatchObject({
      firstMessageContent: 'Review the diff',
      firstMessageRequestedAt: T0,
    });
    expect(setup?.firstMessageDispatchedAt).toBeUndefined();
    expect(setup?.runRequestedAt).toBeUndefined();
  });

  test('a create with no first message leaves both first-message fields undefined', async () => {
    const session = await owner('create-no-first-message');
    const { parentId } = await seedEligibleParent(session, 'create-no-first-message');

    const child = await createChild(session, parentId, 'key-no-first-message');

    const setup = await setupFor(child.chatroomId);
    expect(setup?.firstMessageContent).toBeUndefined();
    expect(setup?.firstMessageRequestedAt).toBeUndefined();
  });

  test('rejects an empty or whitespace first message and writes no child', async () => {
    const session = await owner('create-first-message-empty');
    const { parentId } = await seedEligibleParent(session, 'create-first-message-empty');
    const before = await t.run(async (ctx) => ({
      rooms: (await ctx.db.query('chatroom_rooms').collect()).length,
      setups: (await ctx.db.query('chatroom_ephemeralSetups').collect()).length,
      requests: (await ctx.db.query('chatroom_ephemeralStartRequests').collect()).length,
    }));

    for (const [index, firstMessage] of ['', '   '].entries()) {
      await expect(
        t.mutation(api.chatrooms.createEphemeralChatroom, {
          sessionId: session.sessionId,
          parentChatroomId: parentId,
          idempotencyKey: `key-first-message-empty-${index}`,
          firstMessage,
        })
      ).rejects.toMatchObject({
        data: { code: 'VALIDATION_ERROR', fields: ['firstMessage'] },
      });
    }

    const after = await t.run(async (ctx) => ({
      rooms: (await ctx.db.query('chatroom_rooms').collect()).length,
      setups: (await ctx.db.query('chatroom_ephemeralSetups').collect()).length,
      requests: (await ctx.db.query('chatroom_ephemeralStartRequests').collect()).length,
    }));
    expect(after).toEqual(before);
  });

  test('a repeated create with one key keeps the first stored message', async () => {
    const session = await owner('create-first-message-repeat');
    const { parentId } = await seedEligibleParent(session, 'create-first-message-repeat');

    const first = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'key-first-message-repeat',
      firstMessage: 'first text',
    });
    at(1_000);
    const repeated = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'key-first-message-repeat',
      firstMessage: 'second text',
    });

    expect(repeated).toEqual(first);
    expect(await setupFor(first.chatroomId)).toMatchObject({
      firstMessageContent: 'first text',
      firstMessageRequestedAt: T0,
    });
  });

  test('a create can carry a first message and a run item together', async () => {
    const session = await owner('create-first-message-with-run');
    const { parentId } = await seedEligibleParent(session, 'create-first-message-with-run');
    const itemId = await seedBacklogItem(session, parentId);

    const child = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'key-first-message-with-run',
      runBacklogItemId: itemId,
      firstMessage: 'Review the diff',
    });

    expect(await setupFor(child.chatroomId)).toMatchObject({
      firstMessageContent: 'Review the diff',
      firstMessageRequestedAt: T0,
      runBacklogItemId: itemId,
      runRequestedAt: T0,
    });
  });

  test('a retry keeps every run field, including a pending marker', async () => {
    const session = await owner('create-run-retry');
    const { parentId } = await seedEligibleParent(session, 'create-run-retry');
    const itemId = await seedBacklogItem(session, parentId);
    const child = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'key-run-retry',
      runBacklogItemId: itemId,
    });
    const sentinelMessageId = await t.run((ctx) =>
      ctx.db.insert('chatroom_messages', {
        chatroomId: child.chatroomId,
        senderRole: 'user',
        content: 'sentinel',
        type: 'message',
      })
    );
    const setupBeforeRetry = await setupFor(child.chatroomId);
    await t.run((ctx) =>
      ctx.db.patch('chatroom_ephemeralSetups', setupBeforeRetry._id, {
        runDispatchedAt: T0 - 10,
        runMessageId: sentinelMessageId,
        runSkippedAt: T0 - 5,
        runSkipReason: 'chatroom-not-active',
      })
    );
    const claimed = await claim(session);
    await t.mutation(api.ephemeralStarts.complete, {
      sessionId: session.sessionId,
      requestId: claimed!.requestId,
      status: 'failed',
      errorCategory: 'workspace-missing',
    });

    at(100);
    const retried = await t.mutation(api.chatrooms.retryEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });

    expect(retried.startRequestId).not.toBe(child.startRequestId);
    expect(await setupFor(child.chatroomId)).toMatchObject({
      runBacklogItemId: itemId,
      runRequestedAt: T0,
      runDispatchedAt: T0 - 10,
      runMessageId: sentinelMessageId,
      runSkippedAt: T0 - 5,
      runSkipReason: 'chatroom-not-active',
    });
  });

  test('retry replaces the request on a failed child and returns the current id otherwise', async () => {
    const session = await owner('create-retry');
    const { parentId } = await seedEligibleParent(session, 'create-retry');
    const child = await createChild(session, parentId, 'key-retry');

    // Preparing: retry returns the current request and creates nothing.
    await expect(
      t.mutation(api.chatrooms.retryEphemeralChatroom, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).resolves.toEqual({ startRequestId: child.startRequestId });

    const claimed = await claim(session);
    expect(claimed?.requestId).toBe(child.startRequestId);
    await t.mutation(api.ephemeralStarts.complete, {
      sessionId: session.sessionId,
      requestId: child.startRequestId,
      status: 'failed',
      errorCategory: 'workspace-missing',
    });

    at(100);
    const retried = await t.mutation(api.chatrooms.retryEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(retried.startRequestId).not.toBe(child.startRequestId);
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('chatroom_ephemeralSetups')
          .withIndex('by_userId_idempotencyKey', (q) => q.eq('userId', session.userId))
          .collect()
      )
    ).toHaveLength(1);
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('chatroom_rooms')
          .withIndex('by_ownerId', (q) => q.eq('ownerId', session.userId))
          .collect()
      )
    ).toHaveLength(2);
  });
});

// ─── Retry after a committed copy ───────────────────────────────────────────

describe('retry after a committed copy', () => {
  async function failedAfterCopy(
    session: Owner,
    seed: { parentId: ChatroomId; hostId: string },
    key: string
  ): Promise<{ chatroomId: ChatroomId; requestId: Id<'chatroom_ephemeralStartRequests'> }> {
    const child = await createChild(session, seed.parentId, key);
    const claimed = await claim(session, seed.hostId);
    expect(claimed?.requestId).toBe(child.startRequestId);
    await t.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      workingDir: `/Users/proof/.chatroom/fleets/hash/workspaces/${key}-old`,
    });
    await t.mutation(api.ephemeralStarts.complete, {
      sessionId: session.sessionId,
      requestId: child.startRequestId,
      status: 'failed',
      errorCategory: 'workspace-register-failed',
    });
    return { chatroomId: child.chatroomId, requestId: child.startRequestId };
  }

  test('a retry removes the old workspace rows and keeps the old copy host for cleanup', async () => {
    const session = await owner('retry-post-copy');
    const seed = await seedEligibleParent(session, 'retry-post-copy');
    const child = await failedAfterCopy(session, seed, 'key-retry-post-copy');
    expect(await workspacesFor(child.chatroomId)).toHaveLength(1);

    at(100);
    const retried = await t.mutation(api.chatrooms.retryEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(retried.startRequestId).not.toBe(child.requestId);
    expect(await workspacesFor(child.chatroomId)).toEqual([]);
    expect(await primaryFor(child.chatroomId)).toBeNull();
    expect(await setupFor(child.chatroomId)).toMatchObject({
      startRequestId: retried.startRequestId,
      sourceMachineId: seed.machineId,
      staleCopyHostIds: [seed.hostId],
    });
    expect((await setupFor(child.chatroomId))?.copyCompletedAt).toBeUndefined();
    expect((await setupFor(child.chatroomId))?.copyHostId).toBeUndefined();

    await claim(session, seed.hostId);
    const workingDir = '/Users/proof/.chatroom/fleets/hash/workspaces/key-retry-post-copy-new';
    await t.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      workingDir,
    });
    const workspaces = await workspacesFor(child.chatroomId);
    expect(workspaces).toHaveLength(1);
    expect(workspaces[0]).toMatchObject({ machineId: seed.machineId, workingDir });
    expect((await primaryFor(child.chatroomId))?.workspaceId).toBe(workspaces[0]!._id);
    expect((await setupFor(child.chatroomId))?.staleCopyHostIds).toBeUndefined();
    await completeReady(session, retried.startRequestId);
  });

  test('a delete before the retried request is claimed still cleans the old copy host', async () => {
    const session = await owner('retry-delete');
    const seed = await seedEligibleParent(session, 'retry-delete');
    const child = await failedAfterCopy(session, seed, 'key-retry-delete');

    at(100);
    await t.mutation(api.chatrooms.retryEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    await expect(
      t.mutation(api.chatrooms.deleteEphemeralChatroom, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).resolves.toEqual({ status: 'pending' });
    expect(await setupFor(child.chatroomId)).toMatchObject({
      deleteState: 'requested',
      deleteHostId: seed.hostId,
      cleanupKind: 'delete',
    });

    const claimed = await t.mutation(api.ephemeralDeletes.claimNext, {
      sessionId: session.sessionId,
      hostId: seed.hostId,
    });
    expect(claimed).toMatchObject({ chatroomId: child.chatroomId });
    await t.mutation(api.chatrooms.writeEphemeralDeleteAcknowledged, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      hostId: seed.hostId,
    });
    expect(await t.run((ctx) => ctx.db.get('chatroom_rooms', child.chatroomId))).toBeNull();
    expect(await setupFor(child.chatroomId)).toBeNull();
  });

  test('a completion before the retried request is claimed still cleans the old copy host', async () => {
    const session = await owner('retry-complete');
    const seed = await seedEligibleParent(session, 'retry-complete');
    const child = await failedAfterCopy(session, seed, 'key-retry-complete');

    at(100);
    await t.mutation(api.chatrooms.retryEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    await expect(
      t.mutation(api.chatrooms.complete, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).resolves.toMatchObject({ success: true });
    expect(await setupFor(child.chatroomId)).toMatchObject({
      deleteState: 'requested',
      deleteHostId: seed.hostId,
      cleanupKind: 'archive',
    });

    await t.mutation(api.ephemeralDeletes.claimNext, {
      sessionId: session.sessionId,
      hostId: seed.hostId,
    });
    await t.mutation(api.chatrooms.writeEphemeralDeleteAcknowledged, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      hostId: seed.hostId,
    });
    expect(await t.run((ctx) => ctx.db.get('chatroom_rooms', child.chatroomId))).toMatchObject({
      status: 'completed',
    });
    expect(await setupFor(child.chatroomId)).toBeNull();
  });

  test('a different host claim keeps the old copy host as a cleanup obligation', async () => {
    const session = await owner('retry-other-host');
    const seed = await seedEligibleParent(session, 'retry-other-host');
    const child = await failedAfterCopy(session, seed, 'key-retry-other-host');
    const nextMachineId = 'machine-retry-other-host-next';
    const nextHostId = 'host-retry-other-host-next';
    await seedMachine(nextMachineId, session.userId);
    await seedHost(session.userId, { hostId: nextHostId, servedMachineId: nextMachineId });
    await t.run(async (ctx) => {
      const parentWorkspace = await ctx.db
        .query('chatroom_workspaces')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', seed.parentId))
        .first();
      expect(parentWorkspace).not.toBeNull();
      await ctx.db.patch('chatroom_workspaces', parentWorkspace!._id, {
        machineId: nextMachineId,
        workingDir: '/Users/proof/repo-next',
      });
    });

    at(100);
    const retried = await t.mutation(api.chatrooms.retryEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(await setupFor(child.chatroomId)).toMatchObject({
      sourceMachineId: nextMachineId,
      sourceWorkingDir: '/Users/proof/repo-next',
      staleCopyHostIds: [seed.hostId],
    });
    const claimedByNext = await claim(session, nextHostId);
    expect(claimedByNext?.requestId).toBe(retried.startRequestId);
    const nextWorkingDir =
      '/Users/proof/.chatroom/fleets/hash/workspaces/key-retry-other-host-next';
    await t.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      workingDir: nextWorkingDir,
    });
    const workspaces = await workspacesFor(child.chatroomId);
    expect(workspaces).toHaveLength(1);
    expect(workspaces[0]).toMatchObject({ machineId: nextMachineId, workingDir: nextWorkingDir });
    expect((await primaryFor(child.chatroomId))?.workspaceId).toBe(workspaces[0]!._id);
    expect((await setupFor(child.chatroomId))?.staleCopyHostIds).toEqual([seed.hostId]);

    await expect(
      t.mutation(api.chatrooms.deleteEphemeralChatroom, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).resolves.toEqual({ status: 'pending' });
    expect(await setupFor(child.chatroomId)).toMatchObject({
      deleteState: 'requested',
      deleteHostId: nextHostId,
      remainingCleanupHostIds: [seed.hostId],
    });

    await t.mutation(api.ephemeralDeletes.claimNext, {
      sessionId: session.sessionId,
      hostId: nextHostId,
    });
    await t.mutation(api.chatrooms.writeEphemeralDeleteAcknowledged, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      hostId: nextHostId,
    });
    // The first host finished; the old copy host is still due cleanup.
    expect(await setupFor(child.chatroomId)).toMatchObject({
      deleteState: 'requested',
      deleteHostId: seed.hostId,
    });
    expect(await t.run((ctx) => ctx.db.get('chatroom_rooms', child.chatroomId))).not.toBeNull();

    await t.mutation(api.ephemeralDeletes.claimNext, {
      sessionId: session.sessionId,
      hostId: seed.hostId,
    });
    await t.mutation(api.chatrooms.writeEphemeralDeleteAcknowledged, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      hostId: seed.hostId,
    });
    expect(await t.run((ctx) => ctx.db.get('chatroom_rooms', child.chatroomId))).toBeNull();
    expect(await setupFor(child.chatroomId)).toBeNull();
  });
});

// ─── Team inheritance at create time ────────────────────────────────────────

describe('createEphemeralChatroom team inheritance', () => {
  test('the child resolves its parent team at the public query seam', async () => {
    const session = await owner('inherit-duo');
    const { parentId } = await seedEligibleParent(session, 'inherit-duo');
    await assignTeam(parentId, session.userId, 'duo@1');

    const child = await createChild(session, parentId, 'team-key');
    const assignment = await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', child.chatroomId))
        .first()
    );
    expect(assignment).toMatchObject({ teamStructureId: 'duo@1', updatedBy: session.userId });
    const parentTeam = await t.query(api.chatrooms.getTeamStructureForChatroom, {
      sessionId: session.sessionId,
      chatroomId: parentId,
    });
    const childTeam = await t.query(api.chatrooms.getTeamStructureForChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(childTeam).toMatchObject({ teamId: 'duo', teamStructureId: 'duo@1' });
    expect(childTeam?.roles).toEqual(parentTeam?.roles);
  });

  test('a parent with no assignment yields the default preset with roles', async () => {
    const session = await owner('inherit-default');
    const { parentId } = await seedEligibleParent(session, 'inherit-default');

    const child = await createChild(session, parentId, 'team-key');
    const childTeam = await t.query(api.chatrooms.getTeamStructureForChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(childTeam).toMatchObject({ teamId: 'trio-v2', teamStructureId: 'trio-v2@1' });
    expect(childTeam?.roles.length).toBeGreaterThan(0);
  });

  test('a non-preset parent passes its persisted roles and entry point to the child', async () => {
    const session = await owner('inherit-custom');
    const { parentId } = await seedEligibleParent(session, 'inherit-custom');
    await t.run((ctx) =>
      ctx.db.patch('chatroom_rooms', parentId, {
        teamRoles: ['alpha', 'beta'],
        teamEntryPoint: 'beta',
      })
    );
    await assignTeam(parentId, session.userId, 'acme-team');

    const child = await createChild(session, parentId, 'team-key');
    const childTeam = await t.query(api.chatrooms.getTeamStructureForChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(childTeam).toMatchObject({ teamStructureId: 'acme-team', entryPoint: 'beta' });
    expect(childTeam?.roles.map(({ role }) => role)).toEqual(['alpha', 'beta']);
  });

  test('a preset parent does not copy its stale deprecated role fields', async () => {
    const session = await owner('inherit-preset-stale');
    const { parentId } = await seedEligibleParent(session, 'inherit-preset-stale');
    await t.run((ctx) =>
      ctx.db.patch('chatroom_rooms', parentId, {
        teamRoles: ['stale-role'],
        teamEntryPoint: 'stale-role',
      })
    );
    await assignTeam(parentId, session.userId, 'duo@1');

    const child = await createChild(session, parentId, 'team-key');
    const childRoom = await t.run((ctx) => ctx.db.get('chatroom_rooms', child.chatroomId));
    expect(childRoom?.teamRoles).toBeUndefined();
    expect(childRoom?.teamEntryPoint).toBeUndefined();
    const childTeam = await t.query(api.chatrooms.getTeamStructureForChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(childTeam).toMatchObject({ teamId: 'duo', teamStructureId: 'duo@1' });
    expect(childTeam?.roles.map(({ role }) => role)).not.toContain('stale-role');
  });

  test('a repeated create with one key leaves exactly one assignment row', async () => {
    const session = await owner('inherit-repeat');
    const { parentId } = await seedEligibleParent(session, 'inherit-repeat');
    await assignTeam(parentId, session.userId, 'duo@1');

    const first = await createChild(session, parentId, 'team-key');
    const repeated = await createChild(session, parentId, 'team-key');
    expect(repeated).toEqual(first);
    const rows = await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', first.chatroomId))
        .collect()
    );
    expect(rows).toHaveLength(1);
  });

  test('a later parent switch does not change the child', async () => {
    const session = await owner('inherit-snapshot');
    const { parentId } = await seedEligibleParent(session, 'inherit-snapshot');
    await assignTeam(parentId, session.userId, 'duo@1');
    const child = await createChild(session, parentId, 'team-key');

    await assignTeam(parentId, session.userId, 'solo@1');

    const childTeam = await t.query(api.chatrooms.getTeamStructureForChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(childTeam).toMatchObject({ teamId: 'duo', teamStructureId: 'duo@1' });
  });
});

// ─── Team choice at create time ─────────────────────────────────────────────

describe('createEphemeralChatroom team choice', () => {
  test('writes the chosen preset structure id and leaves deprecated fields absent', async () => {
    const session = await owner('choice-team');
    const { parentId } = await seedEligibleParent(session, 'choice-team');
    await t.run((ctx) =>
      ctx.db.patch('chatroom_rooms', parentId, {
        teamRoles: ['alpha', 'beta'],
        teamEntryPoint: 'beta',
      })
    );
    await assignTeam(parentId, session.userId, 'acme-team');

    const child = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'choice-team-key',
      teamPresetId: 'duo',
    });

    expect(await teamAssignmentFor(child.chatroomId)).toMatchObject({
      teamStructureId: 'duo@1',
      updatedBy: session.userId,
      updatedAt: T0,
    });
    const childRow = await t.run((ctx) => ctx.db.get('chatroom_rooms', child.chatroomId));
    expect(childRow?.teamRoles).toBeUndefined();
    expect(childRow?.teamEntryPoint).toBeUndefined();
    const childTeam = await t.query(api.chatrooms.getTeamStructureForChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(childTeam).toMatchObject({ teamId: 'duo', teamStructureId: 'duo@1' });
  });

  test('maps every selectable team preset to its structure id', async () => {
    const session = await owner('choice-team-all');
    const { parentId } = await seedEligibleParent(session, 'choice-team-all');

    for (const [index, [teamPresetId, teamStructureId]] of (
      [
        ['duo', 'duo@1'],
        ['solo', 'solo@1'],
        ['trio-v2', 'trio-v2@1'],
      ] as const
    ).entries()) {
      const child = await t.mutation(api.chatrooms.createEphemeralChatroom, {
        sessionId: session.sessionId,
        parentChatroomId: parentId,
        idempotencyKey: `choice-team-all-${index}`,
        teamPresetId,
      });
      expect(await teamAssignmentFor(child.chatroomId)).toMatchObject({
        teamStructureId,
        updatedBy: session.userId,
      });
    }
  });

  test('rejects a non-selectable team preset before any write', async () => {
    const session = await owner('choice-team-invalid');
    const { parentId, machineId } = await seedEligibleParent(session, 'choice-team-invalid');
    await assignTeam(parentId, session.userId, 'duo@1');
    const parentPresetId = await seedPreset(session, machineId, 'Parent work', 'duo');
    await setSelection(parentId, session.userId, parentPresetId);
    const before = await rowCounts();

    for (const [index, teamPresetId] of [
      'trio',
      'trio@1',
      'duo@1',
      'solo@1',
      'custom-team',
      '',
    ].entries()) {
      await expect(
        t.mutation(api.chatrooms.createEphemeralChatroom, {
          sessionId: session.sessionId,
          parentChatroomId: parentId,
          idempotencyKey: `choice-team-invalid-${index}`,
          teamPresetId,
        })
      ).rejects.toMatchObject({
        data: { code: 'VALIDATION_ERROR', fields: ['teamPresetId'] },
      });
    }

    expect(await rowCounts()).toEqual(before);
  });
});

// ─── Standing instruction inheritance at create time ───────────────────────

describe('createEphemeralChatroom standing instruction inheritance', () => {
  async function setParentInstruction(
    parentId: ChatroomId,
    fields: {
      standingInstructions?: string;
      standingInstructionsEnabled?: boolean;
      standingInstructionsTitle?: string;
    }
  ): Promise<void> {
    await t.run((ctx) => ctx.db.patch('chatroom_rooms', parentId, fields));
  }

  test('copies the active instruction as one trimmed snapshot', async () => {
    const session = await owner('inherit-instruction');
    const { parentId } = await seedEligibleParent(session, 'inherit-instruction');
    await setParentInstruction(parentId, {
      standingInstructions: '  Always run the focused test  ',
      standingInstructionsEnabled: true,
      standingInstructionsTitle: '  Focused tests  ',
    });

    const child = await createChild(session, parentId, 'instruction-key');
    const childRow = await t.run((ctx) => ctx.db.get('chatroom_rooms', child.chatroomId));
    expect(childRow).not.toBeNull();
    expect(childRow).toMatchObject({
      standingInstructions: 'Always run the focused test',
      standingInstructionsEnabled: true,
      standingInstructionsTitle: 'Focused tests',
    });

    const read = await t.query(api.standingInstructions.get, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(read).toEqual({
      content: 'Always run the focused test',
      enabled: true,
      title: 'Focused tests',
    });
    expect(getActiveStandingInstructions(childRow!)).toBe('Always run the focused test');
  });

  test('copies nothing from a disabled parent instruction', async () => {
    const session = await owner('inherit-instruction-disabled');
    const { parentId } = await seedEligibleParent(session, 'inherit-instruction-disabled');
    await setParentInstruction(parentId, {
      standingInstructions: 'Never inherit this',
      standingInstructionsEnabled: false,
      standingInstructionsTitle: 'Disabled',
    });

    const child = await createChild(session, parentId, 'instruction-key');
    const childRow = await t.run((ctx) => ctx.db.get('chatroom_rooms', child.chatroomId));
    expect(childRow?.standingInstructions).toBeUndefined();
    expect(childRow?.standingInstructionsEnabled).toBeUndefined();
    expect(childRow?.standingInstructionsTitle).toBeUndefined();

    const read = await t.query(api.standingInstructions.get, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(read).toEqual({ content: '', enabled: false, title: '' });
  });

  test('copies nothing from a whitespace-only parent instruction', async () => {
    const session = await owner('inherit-instruction-blank');
    const { parentId } = await seedEligibleParent(session, 'inherit-instruction-blank');
    await setParentInstruction(parentId, {
      standingInstructions: '   \n  ',
      standingInstructionsEnabled: true,
      standingInstructionsTitle: 'Blank',
    });

    const child = await createChild(session, parentId, 'instruction-key');
    const childRow = await t.run((ctx) => ctx.db.get('chatroom_rooms', child.chatroomId));
    expect(childRow?.standingInstructions).toBeUndefined();
    expect(childRow?.standingInstructionsEnabled).toBeUndefined();
    expect(childRow?.standingInstructionsTitle).toBeUndefined();

    const read = await t.query(api.standingInstructions.get, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(read).toEqual({ content: '', enabled: false, title: '' });
  });

  test('a legacy active parent without a title copies content and enabled only', async () => {
    const session = await owner('inherit-instruction-legacy');
    const { parentId } = await seedEligibleParent(session, 'inherit-instruction-legacy');
    await setParentInstruction(parentId, {
      standingInstructions: 'Legacy instruction',
      standingInstructionsEnabled: true,
    });

    const child = await createChild(session, parentId, 'instruction-key');
    const childRow = await t.run((ctx) => ctx.db.get('chatroom_rooms', child.chatroomId));
    expect(childRow).toMatchObject({
      standingInstructions: 'Legacy instruction',
      standingInstructionsEnabled: true,
    });
    expect(childRow?.standingInstructionsTitle).toBeUndefined();

    const read = await t.query(api.standingInstructions.get, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(read).toEqual({ content: 'Legacy instruction', enabled: true, title: '' });
  });

  test('a later parent change does not change the child snapshot', async () => {
    const session = await owner('inherit-instruction-snapshot');
    const { parentId } = await seedEligibleParent(session, 'inherit-instruction-snapshot');
    await setParentInstruction(parentId, {
      standingInstructions: 'Create-time instruction',
      standingInstructionsEnabled: true,
      standingInstructionsTitle: 'Create-time title',
    });
    const child = await createChild(session, parentId, 'instruction-key');

    await setParentInstruction(parentId, {
      standingInstructions: 'Changed later',
      standingInstructionsEnabled: true,
      standingInstructionsTitle: 'Changed title',
    });

    const childRow = await t.run((ctx) => ctx.db.get('chatroom_rooms', child.chatroomId));
    expect(childRow).toMatchObject({
      standingInstructions: 'Create-time instruction',
      standingInstructionsEnabled: true,
      standingInstructionsTitle: 'Create-time title',
    });
    const read = await t.query(api.standingInstructions.get, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(read).toEqual({
      content: 'Create-time instruction',
      enabled: true,
      title: 'Create-time title',
    });
  });

  test('a retry keeps the child values after the parent changes', async () => {
    const session = await owner('inherit-instruction-retry');
    const { parentId } = await seedEligibleParent(session, 'inherit-instruction-retry');
    await setParentInstruction(parentId, {
      standingInstructions: 'Keep this on retry',
      standingInstructionsEnabled: true,
      standingInstructionsTitle: 'Retry title',
    });
    const child = await createChild(session, parentId, 'instruction-key');
    await claim(session);
    await t.mutation(api.ephemeralStarts.complete, {
      sessionId: session.sessionId,
      requestId: child.startRequestId,
      status: 'failed',
      errorCategory: 'workspace-missing',
    });
    await setParentInstruction(parentId, {
      standingInstructions: 'Parent changed before retry',
      standingInstructionsEnabled: true,
      standingInstructionsTitle: 'Changed title',
    });

    at(100);
    const retried = await t.mutation(api.chatrooms.retryEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(retried.startRequestId).not.toBe(child.startRequestId);
    const childRow = await t.run((ctx) => ctx.db.get('chatroom_rooms', child.chatroomId));
    expect(childRow).toMatchObject({
      standingInstructions: 'Keep this on retry',
      standingInstructionsEnabled: true,
      standingInstructionsTitle: 'Retry title',
    });
  });

  test('an idempotent repeat does not re-copy after the parent changes', async () => {
    const session = await owner('inherit-instruction-repeat');
    const { parentId } = await seedEligibleParent(session, 'inherit-instruction-repeat');
    await setParentInstruction(parentId, {
      standingInstructions: 'Original instruction',
      standingInstructionsEnabled: true,
      standingInstructionsTitle: 'Original title',
    });
    const first = await createChild(session, parentId, 'instruction-key');
    await setParentInstruction(parentId, {
      standingInstructions: 'Parent changed before repeat',
      standingInstructionsEnabled: true,
      standingInstructionsTitle: 'Changed title',
    });

    const repeated = await createChild(session, parentId, 'instruction-key');
    expect(repeated).toEqual(first);
    const childRow = await t.run((ctx) => ctx.db.get('chatroom_rooms', first.chatroomId));
    expect(childRow).toMatchObject({
      standingInstructions: 'Original instruction',
      standingInstructionsEnabled: true,
      standingInstructionsTitle: 'Original title',
    });
  });
});

// ─── Agent model preset selection inheritance at create time ───────────────

describe('createEphemeralChatroom preset selection inheritance', () => {
  test('copies the parent selection and lists it as the child active preset', async () => {
    const session = await owner('inherit-preset');
    const { parentId, machineId } = await seedEligibleParent(session, 'inherit-preset');
    await assignTeam(parentId, session.userId, 'duo@1');
    const presetId = await seedPreset(session, machineId, 'Deep work');
    await setSelection(parentId, session.userId, presetId);

    const child = await createChild(session, parentId, 'preset-key');

    const rows = await selectionsFor(child.chatroomId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      chatroomId: child.chatroomId,
      userId: session.userId,
      presetId,
      updatedAt: T0,
    });

    const childWorkspaceId = await seedWorkspace(child.chatroomId, machineId);
    const list = await t.query(api.agentModelPresets.listAgentModelPresets, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      workspaceId: childWorkspaceId,
    });
    expect(list.activePreset).toMatchObject({ presetId, name: 'Deep work' });
  });

  test('copies nothing when the parent has no selection', async () => {
    const session = await owner('inherit-preset-none');
    const { parentId } = await seedEligibleParent(session, 'inherit-preset-none');
    await assignTeam(parentId, session.userId, 'duo@1');

    const child = await createChild(session, parentId, 'preset-key');

    expect(await selectionsFor(child.chatroomId)).toHaveLength(0);
  });

  test('a repeated create with one key leaves exactly one selection row', async () => {
    const session = await owner('inherit-preset-repeat');
    const { parentId, machineId } = await seedEligibleParent(session, 'inherit-preset-repeat');
    await assignTeam(parentId, session.userId, 'duo@1');
    const presetId = await seedPreset(session, machineId, 'Deep work');
    await setSelection(parentId, session.userId, presetId);
    const first = await createChild(session, parentId, 'preset-key');

    const otherPresetId = await seedPreset(session, machineId, 'Other work');
    await repointSelection(parentId, otherPresetId);
    const repeated = await createChild(session, parentId, 'preset-key');

    expect(repeated).toEqual(first);
    const rows = await selectionsFor(first.chatroomId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ presetId, updatedAt: T0 });
  });

  test('a later parent selection change does not change the child', async () => {
    const session = await owner('inherit-preset-snapshot');
    const { parentId, machineId } = await seedEligibleParent(session, 'inherit-preset-snapshot');
    await assignTeam(parentId, session.userId, 'duo@1');
    const presetId = await seedPreset(session, machineId, 'Deep work');
    await setSelection(parentId, session.userId, presetId);
    const child = await createChild(session, parentId, 'preset-key');

    const otherPresetId = await seedPreset(session, machineId, 'Other work');
    await repointSelection(parentId, otherPresetId);

    const rows = await selectionsFor(child.chatroomId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ presetId, updatedAt: T0 });
  });

  test('inherits the main parent selection when addressed by a sibling', async () => {
    const session = await owner('inherit-preset-sibling');
    const { parentId, machineId } = await seedEligibleParent(session, 'inherit-preset-sibling');
    await assignTeam(parentId, session.userId, 'duo@1');
    const presetId = await seedPreset(session, machineId, 'Deep work');
    await setSelection(parentId, session.userId, presetId);
    const existingChild = await seedChild(session.userId, parentId, 'existing child');
    const siblingPresetId = await seedPreset(session, machineId, 'Sibling work');
    await setSelection(existingChild, session.userId, siblingPresetId);

    const child = await createChild(session, existingChild, 'preset-key');

    const childRow = await t.run((ctx) => ctx.db.get('chatroom_rooms', child.chatroomId));
    expect(childRow).toMatchObject({ parentChatroomId: parentId });
    const rows = await selectionsFor(child.chatroomId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: session.userId, presetId });
  });

  test('deleting the child removes its copied selection row', async () => {
    const session = await owner('inherit-preset-delete');
    const { parentId, machineId } = await seedEligibleParent(session, 'inherit-preset-delete');
    await assignTeam(parentId, session.userId, 'duo@1');
    const presetId = await seedPreset(session, machineId, 'Deep work');
    await setSelection(parentId, session.userId, presetId);
    const child = await createChild(session, parentId, 'preset-key');
    expect(await selectionsFor(child.chatroomId)).toHaveLength(1);

    const result = await t.mutation(api.chatrooms.deleteEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });

    expect(result).toEqual({ status: 'deleted' });
    expect(await t.run((ctx) => ctx.db.get('chatroom_rooms', child.chatroomId))).toBeNull();
    expect(await selectionsFor(child.chatroomId)).toHaveLength(0);
    expect(await selectionsFor(parentId)).toHaveLength(1);
  });

  test('completing the child removes its copied selection row and keeps the room', async () => {
    const session = await owner('inherit-preset-complete');
    const { parentId, machineId } = await seedEligibleParent(session, 'inherit-preset-complete');
    await assignTeam(parentId, session.userId, 'duo@1');
    const presetId = await seedPreset(session, machineId, 'Deep work');
    await setSelection(parentId, session.userId, presetId);
    const child = await createChild(session, parentId, 'preset-key');
    expect(await selectionsFor(child.chatroomId)).toHaveLength(1);

    const result = await t.mutation(api.chatrooms.complete, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });

    expect(result).toMatchObject({ success: true });
    expect(await t.run((ctx) => ctx.db.get('chatroom_rooms', child.chatroomId))).toMatchObject({
      status: 'completed',
    });
    expect(await setupFor(child.chatroomId)).toBeNull();
    expect(await selectionsFor(child.chatroomId)).toHaveLength(0);
    expect(await selectionsFor(parentId)).toHaveLength(1);
  });
});

// ─── Preset choice at create time ───────────────────────────────────────────

describe('createEphemeralChatroom preset choice', () => {
  test('writes one selection row for a named preset and leaves the parent row unchanged', async () => {
    const session = await owner('choice-preset');
    const { parentId, machineId } = await seedEligibleParent(session, 'choice-preset');
    await assignTeam(parentId, session.userId, 'duo@1');
    const parentPresetId = await seedPreset(session, machineId, 'Parent work');
    const chosenPresetId = await seedPreset(session, machineId, 'Chosen work');
    await setSelection(parentId, session.userId, parentPresetId);
    const parentBefore = await selectionsFor(parentId);

    const child = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'choice-preset-key',
      agentModelPresetId: chosenPresetId,
    });

    const rows = await selectionsFor(child.chatroomId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      chatroomId: child.chatroomId,
      userId: session.userId,
      presetId: chosenPresetId,
      updatedAt: T0,
    });
    expect(await selectionsFor(parentId)).toEqual(parentBefore);
  });

  test('stores a chosen duo team and a matching named preset in one create', async () => {
    const session = await owner('choice-team-and-preset');
    const { parentId, machineId } = await seedEligibleParent(session, 'choice-team-and-preset');
    const presetId = await seedPreset(session, machineId, 'Duo work', 'duo');

    const child = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'choice-team-and-preset-key',
      teamPresetId: 'duo',
      agentModelPresetId: presetId,
    });

    expect(await teamAssignmentFor(child.chatroomId)).toMatchObject({
      teamStructureId: 'duo@1',
      updatedBy: session.userId,
      updatedAt: T0,
    });
    const rows = await selectionsFor(child.chatroomId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      chatroomId: child.chatroomId,
      userId: session.userId,
      presetId,
      updatedAt: T0,
    });
  });

  test('an absent preset choice copies the parent row when the chosen team has another kind', async () => {
    const session = await owner('choice-team-inherit-preset');
    const { parentId, machineId } = await seedEligibleParent(session, 'choice-team-inherit-preset');
    await assignTeam(parentId, session.userId, 'duo@1');
    const parentPresetId = await seedPreset(session, machineId, 'Parent work');
    await setSelection(parentId, session.userId, parentPresetId);
    const parentBefore = await selectionsFor(parentId);

    const child = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'choice-team-inherit-preset-key',
      teamPresetId: 'solo',
    });

    expect(await teamAssignmentFor(child.chatroomId)).toMatchObject({
      teamStructureId: 'solo@1',
    });
    const rows = await selectionsFor(child.chatroomId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      chatroomId: child.chatroomId,
      userId: session.userId,
      presetId: parentPresetId,
      updatedAt: T0,
    });
    expect(await selectionsFor(parentId)).toEqual(parentBefore);
  });

  test('writes no selection for none even when the parent has one', async () => {
    const session = await owner('choice-preset-none');
    const { parentId, machineId } = await seedEligibleParent(session, 'choice-preset-none');
    await assignTeam(parentId, session.userId, 'duo@1');
    const parentPresetId = await seedPreset(session, machineId, 'Parent work');
    await setSelection(parentId, session.userId, parentPresetId);
    const parentBefore = await selectionsFor(parentId);

    const child = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'choice-preset-none-key',
      agentModelPresetId: 'none',
    });

    expect(await selectionsFor(child.chatroomId)).toHaveLength(0);
    expect(await selectionsFor(parentId)).toEqual(parentBefore);
  });

  test('rejects a preset that is missing, foreign, or out of scope without any write', async () => {
    const session = await owner('choice-preset-invalid');
    const other = await owner('choice-preset-invalid-other');
    const { parentId, machineId } = await seedEligibleParent(session, 'choice-preset-invalid');
    await assignTeam(parentId, session.userId, 'duo@1');

    const deletedPresetId = await seedPreset(session, machineId, 'Deleted work');
    await t.run((ctx) => ctx.db.delete('chatroom_agentModelPresets', deletedPresetId));
    const foreignPresetId = await seedPreset(other, machineId, 'Foreign work');
    const wrongKindPresetId = await seedPreset(session, machineId, 'Wrong kind', 'trio-v2');
    const wrongMachinePresetId = await seedPreset(session, 'machine-elsewhere', 'Wrong machine');
    const parentKindPresetId = await seedPreset(session, machineId, 'Parent-kind work', 'duo');
    const cases: { choice: Id<'chatroom_agentModelPresets'>; teamPresetId?: string }[] = [
      { choice: deletedPresetId },
      { choice: foreignPresetId },
      { choice: wrongKindPresetId },
      { choice: wrongMachinePresetId },
      { choice: parentKindPresetId, teamPresetId: 'solo' },
    ];
    const before = await rowCounts();

    for (const [index, entry] of cases.entries()) {
      await expect(
        t.mutation(api.chatrooms.createEphemeralChatroom, {
          sessionId: session.sessionId,
          parentChatroomId: parentId,
          idempotencyKey: `choice-preset-invalid-${index}`,
          agentModelPresetId: entry.choice,
          ...(entry.teamPresetId === undefined ? {} : { teamPresetId: entry.teamPresetId }),
        })
      ).rejects.toMatchObject({
        data: { code: 'VALIDATION_ERROR', fields: ['agentModelPresetId'] },
      });
    }

    expect(await rowCounts()).toEqual(before);
  });

  test('a later parent change does not reach a named-preset or no-preset child', async () => {
    const session = await owner('choice-preset-snapshot');
    const { parentId, machineId } = await seedEligibleParent(session, 'choice-preset-snapshot');
    await assignTeam(parentId, session.userId, 'duo@1');
    const parentPresetId = await seedPreset(session, machineId, 'Parent work');
    const chosenPresetId = await seedPreset(session, machineId, 'Chosen work');
    const replacementPresetId = await seedPreset(session, machineId, 'Replacement work');
    await setSelection(parentId, session.userId, parentPresetId);

    const namedChild = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'choice-preset-snapshot-named',
      agentModelPresetId: chosenPresetId,
    });
    at(1);
    const noPresetChild = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'choice-preset-snapshot-none',
      agentModelPresetId: 'none',
    });

    await repointSelection(parentId, replacementPresetId);

    const namedRows = await selectionsFor(namedChild.chatroomId);
    expect(namedRows).toHaveLength(1);
    expect(namedRows[0]).toMatchObject({ presetId: chosenPresetId, updatedAt: T0 });
    expect(await selectionsFor(noPresetChild.chatroomId)).toHaveLength(0);
    const parentRows = await selectionsFor(parentId);
    expect(parentRows).toHaveLength(1);
    expect(parentRows[0]).toMatchObject({ presetId: replacementPresetId });
  });

  test('a repeat create keeps the first choices and ignores differing or invalid ones', async () => {
    const session = await owner('choice-repeat');
    const { parentId, machineId } = await seedEligibleParent(session, 'choice-repeat');
    const chosenPresetId = await seedPreset(session, machineId, 'Chosen work', 'duo');
    const deletedPresetId = await seedPreset(session, machineId, 'Deleted work', 'duo');
    await t.run((ctx) => ctx.db.delete('chatroom_agentModelPresets', deletedPresetId));

    const first = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'choice-repeat-key',
      teamPresetId: 'duo',
      agentModelPresetId: chosenPresetId,
    });
    const before = await rowCounts();

    const repeatedValid = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'choice-repeat-key',
      teamPresetId: 'solo',
      agentModelPresetId: 'none',
    });
    const repeatedInvalid = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'choice-repeat-key',
      teamPresetId: 'trio',
      agentModelPresetId: deletedPresetId,
    });

    expect(repeatedValid).toEqual(first);
    expect(repeatedInvalid).toEqual(first);
    expect(await rowCounts()).toEqual(before);
    const teamRows = await t.run((ctx) =>
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', first.chatroomId))
        .collect()
    );
    expect(teamRows).toHaveLength(1);
    expect(teamRows[0]).toMatchObject({ teamStructureId: 'duo@1' });
    const selectionRows = await selectionsFor(first.chatroomId);
    expect(selectionRows).toHaveLength(1);
    expect(selectionRows[0]).toMatchObject({ presetId: chosenPresetId, updatedAt: T0 });
  });

  test('a new idempotency key creates a second child with its own choices', async () => {
    const session = await owner('choice-new-key');
    const { parentId, machineId } = await seedEligibleParent(session, 'choice-new-key');
    const duoPresetId = await seedPreset(session, machineId, 'Duo work', 'duo');
    const soloPresetId = await seedPreset(session, machineId, 'Solo work', 'solo');

    const first = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'choice-new-key-1',
      teamPresetId: 'duo',
      agentModelPresetId: duoPresetId,
    });
    const second = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'choice-new-key-2',
      teamPresetId: 'solo',
      agentModelPresetId: soloPresetId,
    });

    expect(second.chatroomId).not.toBe(first.chatroomId);
    expect(await teamAssignmentFor(first.chatroomId)).toMatchObject({
      teamStructureId: 'duo@1',
    });
    expect(await teamAssignmentFor(second.chatroomId)).toMatchObject({
      teamStructureId: 'solo@1',
    });
    expect((await selectionsFor(first.chatroomId))[0]).toMatchObject({ presetId: duoPresetId });
    expect((await selectionsFor(second.chatroomId))[0]).toMatchObject({ presetId: soloPresetId });
  });

  test('a retry keeps the child team assignment and selection row', async () => {
    const session = await owner('choice-retry');
    const { parentId, machineId } = await seedEligibleParent(session, 'choice-retry');
    const presetId = await seedPreset(session, machineId, 'Chosen work', 'duo');
    const child = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'choice-retry-key',
      teamPresetId: 'duo',
      agentModelPresetId: presetId,
    });
    const assignmentBefore = await teamAssignmentFor(child.chatroomId);
    const selectionsBefore = await selectionsFor(child.chatroomId);

    const claimed = await claim(session);
    expect(claimed?.requestId).toBe(child.startRequestId);
    await t.mutation(api.ephemeralStarts.complete, {
      sessionId: session.sessionId,
      requestId: child.startRequestId,
      status: 'failed',
      errorCategory: 'workspace-missing',
    });

    at(100);
    const retried = await t.mutation(api.chatrooms.retryEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });

    expect(retried.startRequestId).not.toBe(child.startRequestId);
    expect(await teamAssignmentFor(child.chatroomId)).toEqual(assignmentBefore);
    expect(await selectionsFor(child.chatroomId)).toEqual(selectionsBefore);
  });

  test('updateTeam on the child clears only the child selection and keeps the parent row', async () => {
    const session = await owner('choice-child-switch');
    const { parentId, machineId } = await seedEligibleParent(session, 'choice-child-switch');
    await assignTeam(parentId, session.userId, 'duo@1');
    const parentPresetId = await seedPreset(session, machineId, 'Parent work');
    const childPresetId = await seedPreset(session, machineId, 'Child work');
    await setSelection(parentId, session.userId, parentPresetId);
    const parentBefore = await selectionsFor(parentId);
    const child = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'choice-child-switch-key',
      teamPresetId: 'duo',
      agentModelPresetId: childPresetId,
    });
    expect(await selectionsFor(child.chatroomId)).toHaveLength(1);

    const switched = await t.mutation(api.chatrooms.updateTeam, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      teamStructureId: 'solo@1',
    });

    expect(switched.outcome).toBe('switched');
    expect(await teamAssignmentFor(child.chatroomId)).toMatchObject({
      teamStructureId: 'solo@1',
    });
    expect(await selectionsFor(child.chatroomId)).toEqual([]);
    expect(await selectionsFor(parentId)).toEqual(parentBefore);
  });

  test('records the agent model preset choice on the setup row', async () => {
    const session = await owner('choice-setup-field');
    const { parentId, machineId } = await seedEligibleParent(session, 'choice-setup-field');
    await assignTeam(parentId, session.userId, 'duo@1');
    const presetId = await seedPreset(session, machineId, 'Chosen work', 'duo');

    const inheritChild = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'choice-setup-field-inherit',
    });
    const chosenChild = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'choice-setup-field-chosen',
      agentModelPresetId: presetId,
    });
    const noneChild = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'choice-setup-field-none',
      agentModelPresetId: 'none',
    });

    expect((await setupFor(inheritChild.chatroomId))?.agentModelPresetChoice).toBe('inherit');
    expect((await setupFor(chosenChild.chatroomId))?.agentModelPresetChoice).toBe('chosen');
    expect((await setupFor(noneChild.chatroomId))?.agentModelPresetChoice).toBe('chosen');

    const repeated = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'choice-setup-field-inherit',
      agentModelPresetId: presetId,
    });
    expect(repeated).toEqual(inheritChild);
    expect((await setupFor(inheritChild.chatroomId))?.agentModelPresetChoice).toBe('inherit');
  });

  test('a retry keeps the recorded agent model preset choice', async () => {
    const session = await owner('choice-setup-field-retry');
    const { parentId, machineId } = await seedEligibleParent(session, 'choice-setup-field-retry');
    await assignTeam(parentId, session.userId, 'duo@1');
    const presetId = await seedPreset(session, machineId, 'Chosen work', 'duo');
    const child = await t.mutation(api.chatrooms.createEphemeralChatroom, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
      idempotencyKey: 'choice-setup-field-retry',
      agentModelPresetId: presetId,
    });

    const claimed = await claim(session);
    expect(claimed?.requestId).toBe(child.startRequestId);
    await t.mutation(api.ephemeralStarts.complete, {
      sessionId: session.sessionId,
      requestId: child.startRequestId,
      status: 'failed',
      errorCategory: 'workspace-missing',
    });

    at(100);
    await t.mutation(api.chatrooms.retryEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });

    expect((await setupFor(child.chatroomId))?.agentModelPresetChoice).toBe('chosen');
  });
});

// ─── Ephemeral create preset options read ───────────────────────────────────

describe('listEphemeralCreatePresetOptions', () => {
  async function options(session: Owner, parentChatroomId: ChatroomId, teamPresetId?: string) {
    return await t.query(api.agentModelPresets.listEphemeralCreatePresetOptions, {
      sessionId: session.sessionId,
      parentChatroomId,
      ...(teamPresetId === undefined ? {} : { teamPresetId }),
    });
  }

  test('returns the parent preset and the owner presets for the effective team kind and machine', async () => {
    const session = await owner('options-inherit');
    const other = await owner('options-inherit-other');
    const { parentId, machineId } = await seedEligibleParent(session, 'options-inherit');
    await assignTeam(parentId, session.userId, 'trio-v2@1');
    const parentPresetId = await seedPreset(session, machineId, 'Trio work', 'trio-v2');
    const duoPresetId = await seedPreset(session, machineId, 'Duo work', 'duo');
    await seedPreset(session, 'machine-elsewhere', 'Other machine', 'trio-v2');
    await seedPreset(session, machineId, 'Solo work', 'solo');
    await seedPreset(other, machineId, 'Other owner', 'trio-v2');
    await setSelection(parentId, session.userId, parentPresetId);

    expect(await options(session, parentId)).toEqual({
      available: true,
      teamKind: 'trio-v2',
      parentTeamKind: 'trio-v2',
      inheritAvailable: true,
      inheritedPreset: { presetId: parentPresetId, name: 'Trio work' },
      presets: [{ presetId: parentPresetId, name: 'Trio work' }],
    });
    expect(await options(session, parentId, 'duo')).toEqual({
      available: true,
      teamKind: 'duo',
      parentTeamKind: 'trio-v2',
      inheritAvailable: false,
      inheritedPreset: null,
      presets: [{ presetId: duoPresetId, name: 'Duo work' }],
    });
    expect(await options(session, parentId, 'trio-v2')).toEqual({
      available: true,
      teamKind: 'trio-v2',
      parentTeamKind: 'trio-v2',
      inheritAvailable: true,
      inheritedPreset: { presetId: parentPresetId, name: 'Trio work' },
      presets: [{ presetId: parentPresetId, name: 'Trio work' }],
    });
  });

  test('an unassigned parent reports the trio-v2 default team kind', async () => {
    const session = await owner('options-unassigned');
    const { parentId, machineId } = await seedEligibleParent(session, 'options-unassigned');
    const presetId = await seedPreset(session, machineId, 'Trio work', 'trio-v2');

    expect(await options(session, parentId)).toEqual({
      available: true,
      teamKind: 'trio-v2',
      parentTeamKind: 'trio-v2',
      inheritAvailable: true,
      inheritedPreset: null,
      presets: [{ presetId, name: 'Trio work' }],
    });
  });

  test('a parent with a custom structure reports that structure id as the team kind', async () => {
    const session = await owner('options-custom-team');
    const { parentId, machineId } = await seedEligibleParent(session, 'options-custom-team');
    await assignTeam(parentId, session.userId, 'acme-team');
    const presetId = await seedPreset(session, machineId, 'Acme work', 'acme-team');

    expect(await options(session, parentId)).toEqual({
      available: true,
      teamKind: 'acme-team',
      parentTeamKind: 'acme-team',
      inheritAvailable: true,
      inheritedPreset: null,
      presets: [{ presetId, name: 'Acme work' }],
    });
  });

  test('an owned ephemeral child address resolves its main parent kind and machine', async () => {
    const session = await owner('options-child');
    const { parentId, machineId } = await seedEligibleParent(session, 'options-child');
    await assignTeam(parentId, session.userId, 'duo@1');
    const presetId = await seedPreset(session, machineId, 'Duo work', 'duo');
    const child = await seedChild(session.userId, parentId, 'existing child');
    await assignTeam(child, session.userId, 'solo@1');

    expect(await options(session, child)).toEqual({
      available: true,
      teamKind: 'duo',
      parentTeamKind: 'duo',
      inheritAvailable: true,
      inheritedPreset: null,
      presets: [{ presetId, name: 'Duo work' }],
    });
  });

  test('reports no inherited preset when the parent selection is out of scope', async () => {
    const session = await owner('options-out-of-scope');
    const { parentId, machineId } = await seedEligibleParent(session, 'options-out-of-scope');
    await assignTeam(parentId, session.userId, 'trio-v2@1');
    const wrongKindPresetId = await seedPreset(session, machineId, 'Duo work', 'duo');
    await setSelection(parentId, session.userId, wrongKindPresetId);

    expect(await options(session, parentId)).toEqual({
      available: true,
      teamKind: 'trio-v2',
      parentTeamKind: 'trio-v2',
      inheritAvailable: true,
      inheritedPreset: null,
      presets: [],
    });
  });

  test('returns not-main for a missing, foreign, or orphan room', async () => {
    const session = await owner('options-not-main');
    const other = await owner('options-not-main-other');
    const { parentId } = await seedEligibleParent(session, 'options-not-main');
    const missingId = await seedRoom(session.userId, 'deleted options room', 'main');
    await t.run((ctx) => ctx.db.delete('chatroom_rooms', missingId));
    const foreignId = await seedRoom(other.userId, 'foreign options room', 'main');
    const orphan = await seedChild(session.userId, parentId, 'orphan options child');
    await t.run((ctx) => ctx.db.delete('chatroom_rooms', parentId));
    const parentless = await t.run((ctx) =>
      ctx.db.insert('chatroom_rooms', {
        status: 'active',
        ownerId: session.userId,
        name: 'parentless options child',
        type: 'ephemeral',
      })
    );

    for (const roomId of [missingId, foreignId, orphan, parentless]) {
      await expect(options(session, roomId)).resolves.toEqual({
        available: false,
        reason: 'not-main',
      });
    }
  });

  test('returns workspace-missing when the parent has no active primary workspace', async () => {
    const session = await owner('options-no-workspace');
    const parentId = await seedRoom(session.userId, 'no-workspace parent', 'main');
    const removedParentId = await seedRoom(session.userId, 'removed-workspace parent', 'main');
    const removedWorkspaceId = await seedWorkspace(removedParentId, 'machine-removed');
    await t.run((ctx) =>
      ctx.db.patch('chatroom_workspaces', removedWorkspaceId, { removedAt: T0 })
    );

    for (const roomId of [parentId, removedParentId]) {
      await expect(options(session, roomId)).resolves.toEqual({
        available: false,
        reason: 'workspace-missing',
      });
    }
  });

  test('rejects a non-selectable team preset id', async () => {
    const session = await owner('options-invalid-team');
    const { parentId } = await seedEligibleParent(session, 'options-invalid-team');

    await expect(options(session, parentId, 'trio')).rejects.toMatchObject({
      data: { code: 'VALIDATION_ERROR', fields: ['teamPresetId'] },
    });
  });
});

// ─── Phase, claim target and workspace categories ───────────────────────────

describe('phase, target and workspace categories', () => {
  test('the phase reads preparing, starting and ready from the facts', async () => {
    const session = await owner('phases');
    const { parentId } = await seedEligibleParent(session, 'phases');
    const child = await createChild(session, parentId, 'key-phase');
    expect(
      (
        await t.query(api.chatrooms.listEphemeralChildren, {
          sessionId: session.sessionId,
          parentChatroomId: parentId,
        })
      )[0]?.phase
    ).toBe('preparing');

    const claimed = await claim(session);
    expect(claimed?.requestId).toBe(child.startRequestId);
    await t.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      workingDir: '/Users/proof/.chatroom/fleets/hash/workspaces/child',
    });
    expect(
      (
        await t.query(api.chatrooms.listEphemeralChildren, {
          sessionId: session.sessionId,
          parentChatroomId: parentId,
        })
      )[0]?.phase
    ).toBe('starting');

    await completeReady(session, child.startRequestId);
    const ready = (
      await t.query(api.chatrooms.listEphemeralChildren, {
        sessionId: session.sessionId,
        parentChatroomId: parentId,
      })
    )[0];
    expect(ready).toMatchObject({ phase: 'ready' });
    expect(EPHEMERAL_SETUP_PHASES).toContain(ready?.phase);
  });

  test('the host copy registers the child workspace on the source machine', async () => {
    const session = await owner('workspace-copy');
    const { parentId, machineId, hostId } = await seedEligibleParent(session, 'workspace-copy');
    const child = await createChild(session, parentId, 'key-workspace-copy');
    await claim(session);
    const workingDir = '/Users/proof/.chatroom/fleet/workspaces/child-workspace-copy';

    await t.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      workingDir,
    });
    // A retried report keeps one workspace and one primary selection.
    await t.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      workingDir,
    });

    const workspaces = await workspacesFor(child.chatroomId);
    expect(workspaces).toHaveLength(1);
    expect(workspaces[0]).toMatchObject({
      machineId,
      workingDir,
      hostname: 'proof-host',
      registeredBy: 'host',
    });

    const primary = await primaryFor(child.chatroomId);
    expect(primary?.workspaceId).toBe(workspaces[0]!._id);
    expect((await setupFor(child.chatroomId))?.copyHostId).toBe(hostId);
    expect((await setupFor(child.chatroomId))?.machineId).toBeUndefined();
  });

  test('a primary workspace on another machine or path is rebound to the reported copy', async () => {
    const session = await owner('workspace-kept');
    const { parentId, machineId } = await seedEligibleParent(session, 'workspace-kept');
    const child = await createChild(session, parentId, 'key-workspace-kept');
    await claim(session);
    const chosen = await seedWorkspace(child.chatroomId, 'machine-chosen', '/Users/me/picked');
    const workingDir = '/Users/proof/.chatroom/fleet/workspaces/child-workspace-kept';

    await t.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      workingDir,
    });

    const workspaces = await workspacesFor(child.chatroomId);
    expect(workspaces).toHaveLength(1);
    expect(workspaces[0]).toMatchObject({ machineId, workingDir });
    expect(workspaces[0]!._id).not.toBe(chosen);
    expect((await primaryFor(child.chatroomId))?.workspaceId).toBe(workspaces[0]!._id);
  });

  test('a primary workspace on the same machine but another path is rebound to the reported copy', async () => {
    const session = await owner('workspace-kept-path');
    const { parentId, machineId } = await seedEligibleParent(session, 'workspace-kept-path');
    const child = await createChild(session, parentId, 'key-workspace-kept-path');
    await claim(session);
    const chosen = await seedWorkspace(child.chatroomId, machineId, '/Users/me/picked');
    const workingDir = '/Users/proof/.chatroom/fleet/workspaces/child-workspace-kept-path';

    await t.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      workingDir,
    });

    const workspaces = await workspacesFor(child.chatroomId);
    expect(workspaces).toHaveLength(1);
    expect(workspaces[0]).toMatchObject({ machineId, workingDir });
    expect(workspaces[0]!._id).not.toBe(chosen);
    expect((await primaryFor(child.chatroomId))?.workspaceId).toBe(workspaces[0]!._id);
  });

  test('an unusable copy path keeps the copy fact and registers no workspace', async () => {
    const session = await owner('workspace-copy-invalid');
    const { parentId } = await seedEligibleParent(session, 'workspace-copy-invalid');
    const child = await createChild(session, parentId, 'key-workspace-copy-invalid');
    await claim(session);

    // A relative path cannot be a workspace root, so registration refuses it.
    await expect(
      t.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
        workingDir: 'relative/copy',
      })
    ).resolves.toEqual({ ok: true, registered: false });

    expect((await setupFor(child.chatroomId))?.copyCompletedAt).toBe(T0);
    expect(await workspacesFor(child.chatroomId)).toHaveLength(0);
  });

  test('a missing source machine keeps the copy fact and registers no workspace', async () => {
    const session = await owner('workspace-copy-no-machine');
    const { parentId, machineId } = await seedEligibleParent(session, 'workspace-copy-no-machine');
    const child = await createChild(session, parentId, 'key-workspace-copy-no-machine');
    await claim(session);
    await t.run(async (ctx) => {
      const machine = await ctx.db
        .query('chatroom_machines')
        .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
        .first();
      if (machine !== null) await ctx.db.delete('chatroom_machines', machine._id);
    });

    await expect(
      t.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
        workingDir: '/Users/proof/.chatroom/fleet/workspaces/child-workspace-copy-no-machine',
      })
    ).resolves.toEqual({ ok: true, registered: false });

    expect((await setupFor(child.chatroomId))?.copyCompletedAt).toBe(T0);
    expect(await workspacesFor(child.chatroomId)).toHaveLength(0);
  });

  test('a targeted request is claimable only by the target host', async () => {
    const session = await owner('claim-target');
    const { parentId, hostId } = await seedEligibleParent(session, 'claim-target');
    await createChild(session, parentId, 'key-target');

    await expect(claim(session, 'host-b')).resolves.toBeNull();
    const claimed = await claim(session, hostId);
    expect(claimed?.setup).toMatchObject({
      chatroomId: expect.any(String),
      sourceMachineId: 'machine-claim-target',
      sourceWorkingDir: '/Users/proof/repo',
    });
  });

  test('an untargeted request keeps the any-host claim', async () => {
    const session = await owner('claim-any');
    const { parentId } = await seedEligibleParent(session, 'claim-any');
    await t.mutation(api.ephemeralStarts.request, {
      sessionId: session.sessionId,
      idempotencyKey: 'direct-request',
    });
    const claimed = await claim(session, 'host-b');
    expect(claimed).not.toBeNull();
    expect(claimed?.setup).toBeUndefined();
    // The parent seed is only here to keep the fixture shape explicit.
    expect(parentId).toBeTruthy();
  });

  test('a workspace failure stores no failed step and a retired category is rejected', async () => {
    const session = await owner('workspace-category');
    const { parentId } = await seedEligibleParent(session, 'workspace-category');
    const child = await createChild(session, parentId, 'key-workspace');
    await claim(session);

    await t.mutation(api.ephemeralStarts.complete, {
      sessionId: session.sessionId,
      requestId: child.startRequestId,
      status: 'failed',
      errorCategory: 'workspace-copy-failed',
    });
    const childView = (
      await t.query(api.chatrooms.listEphemeralChildren, {
        sessionId: session.sessionId,
        parentChatroomId: parentId,
      })
    )[0];
    expect(childView).toMatchObject({
      phase: 'failed',
      errorCategory: 'workspace-copy-failed',
    });
    expect(childView?.failedStep).toBeUndefined();

    const direct = await t.mutation(api.ephemeralStarts.request, {
      sessionId: session.sessionId,
      idempotencyKey: 'direct-failure',
    });
    await claim(session);
    await expect(
      t.mutation(api.ephemeralStarts.complete, {
        sessionId: session.sessionId,
        requestId: direct.requestId,
        status: 'failed',
        errorCategory: 'image-unavailable' as never,
      })
    ).rejects.toThrow(/Validator error/);
  });
});

// ─── Retention and the requestless setup ───────────────────────────────────

describe('request retention and the requestless setup', () => {
  async function sweepAt(offsetMs: number): Promise<void> {
    at(offsetMs);
    await t.mutation(internal.ephemeralStarts.sweep, {});
    await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  }

  async function readyChild(
    session: Owner,
    parentId: ChatroomId,
    key: string
  ): Promise<{ chatroomId: ChatroomId; startRequestId: Id<'chatroom_ephemeralStartRequests'> }> {
    const child = await createChild(session, parentId, key);
    await claim(session);
    await t.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      workingDir: '/Users/proof/.chatroom/fleets/hash/workspaces/child',
    });
    await completeReady(session, child.startRequestId);
    return child;
  }

  test('a ready child keeps its request and phase after the seven-day retention', async () => {
    const session = await owner('retention-ready');
    const { parentId } = await seedEligibleParent(session, 'retention-ready');
    const child = await readyChild(session, parentId, 'key-retention-ready');

    await sweepAt(EPHEMERAL_START_RETENTION_MS + 1);

    const request = await t.run((ctx) =>
      ctx.db.get('chatroom_ephemeralStartRequests', child.startRequestId)
    );
    expect(request).not.toBeNull();
    expect(request?.expiresAt).toBe(
      T0 + EPHEMERAL_START_RETENTION_MS + 1 + EPHEMERAL_START_RETENTION_MS
    );

    const view = (
      await t.query(api.chatrooms.listEphemeralChildren, {
        sessionId: session.sessionId,
        parentChatroomId: parentId,
      })
    )[0];
    expect(view).toMatchObject({ phase: 'ready' });

    await expect(
      t.mutation(api.chatrooms.retryEphemeralChatroom, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).resolves.toEqual({ startRequestId: child.startRequestId });
  });

  test('a legacy setup without its request still reads ready and refuses a retry', async () => {
    const session = await owner('retention-legacy');
    const { parentId } = await seedEligibleParent(session, 'retention-legacy');
    const child = await readyChild(session, parentId, 'key-retention-legacy');

    await t.run((ctx) => ctx.db.delete('chatroom_ephemeralStartRequests', child.startRequestId));

    const view = (
      await t.query(api.chatrooms.listEphemeralChildren, {
        sessionId: session.sessionId,
        parentChatroomId: parentId,
      })
    )[0];
    expect(view).toMatchObject({ phase: 'ready' });

    await expect(
      t.mutation(api.chatrooms.retryEphemeralChatroom, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
      })
    ).rejects.toMatchObject({ data: { code: 'CONFLICT' } });

    const requests = await t.run((ctx) =>
      ctx.db
        .query('chatroom_ephemeralStartRequests')
        .withIndex('by_userId_idempotencyKey', (q) => q.eq('userId', session.userId))
        .collect()
    );
    expect(requests).toEqual([]);
  });
});

// ─── Backlog redirect ───────────────────────────────────────────────────────

describe('backlog redirect', () => {
  test('every read and write from the child uses the parent row', async () => {
    const session = await owner('backlog-redirect');
    const { parentId } = await seedEligibleParent(session, 'backlog-redirect');
    const child = await createChild(session, parentId, 'key-backlog');

    const itemId = await t.mutation(api.backlog.createBacklogItem, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      content: 'Work from the child',
      createdBy: 'user',
    });
    const stored = await t.run((ctx) => ctx.db.get('chatroom_backlog', itemId));
    expect(stored?.chatroomId).toBe(parentId);

    const fromChild = await t.query(api.backlog.listBacklogItems, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(fromChild.map((item) => item._id)).toEqual([itemId]);

    await t.mutation(api.backlog.updateBacklogItem, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      itemId,
      content: 'Updated from the child',
    });
    expect((await t.run((ctx) => ctx.db.get('chatroom_backlog', itemId)))?.content).toBe(
      'Updated from the child'
    );

    const byIds = await t.query(api.backlog.getBacklogItemsByIds, {
      sessionId: session.sessionId,
      itemIds: [itemId],
      chatroomId: child.chatroomId,
    });
    expect(byIds.map((item) => item._id)).toEqual([itemId]);

    await t.mutation(api.backlog.markBacklogItemForReview, {
      sessionId: session.sessionId,
      chatroomId: parentId,
      itemId,
    });
    const reviewFromChild = await t.query(api.backlog.listBacklogItems, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      statusFilter: 'pending_user_review',
    });
    expect(reviewFromChild.map((item) => item._id)).toEqual([itemId]);

    const childRows = await t.run((ctx) =>
      ctx.db
        .query('chatroom_backlog')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', child.chatroomId))
        .collect()
    );
    expect(childRows).toEqual([]);
  });
});

// ─── Credential warning ─────────────────────────────────────────────────────

describe('credential warning', () => {
  test('a host warning reaches the child view and a retry clears it', async () => {
    const session = await owner('credential-warning');
    const { parentId } = await seedEligibleParent(session, 'credential-warning');
    const child = await createChild(session, parentId, 'key-credential-warning');

    await t.mutation(api.chatrooms.writeEphemeralCredentialWarning, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      warning: 'gh-missing',
    });

    const children = await t.query(api.chatrooms.listEphemeralChildren, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
    });
    expect(children[0]?.credentialWarning).toBe('gh-missing');
    expect((await setupFor(child.chatroomId))?.credentialWarning).toBe('gh-missing');

    await claim(session);
    await t.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
      workingDir: '/Users/proof/.chatroom/fleets/hash/workspaces/child',
    });
    await completeReady(session, child.startRequestId);
    expect(
      (
        await t.query(api.chatrooms.listEphemeralChildren, {
          sessionId: session.sessionId,
          parentChatroomId: parentId,
        })
      )[0]?.credentialWarning
    ).toBe('gh-missing');

    // A failed attempt retries; the retry must never show the old warning.
    at(1_000);
    await t.run(async (ctx) => {
      await ctx.db.patch('chatroom_ephemeralStartRequests', child.startRequestId, {
        status: 'failed',
        errorCategory: 'workspace-register-failed',
      });
    });
    await t.mutation(api.chatrooms.retryEphemeralChatroom, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect(
      (
        await t.query(api.chatrooms.listEphemeralChildren, {
          sessionId: session.sessionId,
          parentChatroomId: parentId,
        })
      )[0]?.credentialWarning
    ).toBeUndefined();
  });

  test('a cleared code removes the field and the four codes are stored', async () => {
    const session = await owner('credential-cleared');
    const { parentId } = await seedEligibleParent(session, 'credential-cleared');
    const child = await createChild(session, parentId, 'key-credential-cleared');

    for (const warning of EPHEMERAL_CREDENTIAL_WARNINGS) {
      await t.mutation(api.chatrooms.writeEphemeralCredentialWarning, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
        warning,
      });
      expect((await setupFor(child.chatroomId))?.credentialWarning).toBe(warning);
    }

    await t.mutation(api.chatrooms.writeEphemeralCredentialWarning, {
      sessionId: session.sessionId,
      chatroomId: child.chatroomId,
    });
    expect((await setupFor(child.chatroomId))?.credentialWarning).toBeUndefined();
    const children = await t.query(api.chatrooms.listEphemeralChildren, {
      sessionId: session.sessionId,
      parentChatroomId: parentId,
    });
    expect(children[0]?.credentialWarning).toBeUndefined();
  });

  test('a foreign session is refused and an unknown code is rejected', async () => {
    const session = await owner('credential-refused');
    const intruder = await owner('credential-intruder');
    const { parentId } = await seedEligibleParent(session, 'credential-refused');
    const child = await createChild(session, parentId, 'key-credential-refused');

    await expect(
      t.mutation(api.chatrooms.writeEphemeralCredentialWarning, {
        sessionId: intruder.sessionId,
        chatroomId: child.chatroomId,
        warning: 'gh-missing',
      })
    ).rejects.toThrow();
    expect((await setupFor(child.chatroomId))?.credentialWarning).toBeUndefined();

    await expect(
      t.mutation(api.chatrooms.writeEphemeralCredentialWarning, {
        sessionId: session.sessionId,
        chatroomId: child.chatroomId,
        // A code outside the union never reaches the handler.
        warning: 'raw-host-text' as never,
      })
    ).rejects.toThrow();
    expect((await setupFor(child.chatroomId))?.credentialWarning).toBeUndefined();
  });

  test('a warning for a setup that is gone is ignored', async () => {
    const session = await owner('credential-ignored');
    const { parentId } = await seedEligibleParent(session, 'credential-ignored');

    await expect(
      t.mutation(api.chatrooms.writeEphemeralCredentialWarning, {
        sessionId: session.sessionId,
        chatroomId: parentId,
        warning: 'git-missing',
      })
    ).resolves.toEqual({ ok: true, ignored: true });
  });
});

// ─── Migration ──────────────────────────────────────────────────────────────

describe('backfillChatroomRoomType', () => {
  test('sets main on legacy rows, never overwrites, and is idempotent', async () => {
    const session = await owner('type-backfill');
    const legacyId = await seedRoom(session.userId, 'legacy-backfill');
    const explicitId = await seedRoom(session.userId, 'ephemeral-backfill', 'ephemeral');

    // convex-test keeps one database for the whole file, so earlier cases leave
    // more than 100 rooms behind. Cover them all in one batch.
    await t.mutation(internal.migrations.backfillChatroomRoomType, {
      cursor: null,
      batchSize: 1_000,
      reset: true,
    });
    expect((await t.run((ctx) => ctx.db.get('chatroom_rooms', legacyId)))?.type).toBe('main');
    expect((await t.run((ctx) => ctx.db.get('chatroom_rooms', explicitId)))?.type).toBe(
      'ephemeral'
    );

    await t.mutation(internal.migrations.backfillChatroomRoomType, {
      cursor: null,
      batchSize: 1_000,
      reset: true,
    });
    expect((await t.run((ctx) => ctx.db.get('chatroom_rooms', legacyId)))?.type).toBe('main');
    expect((await t.run((ctx) => ctx.db.get('chatroom_rooms', explicitId)))?.type).toBe(
      'ephemeral'
    );
  });
});

// Keep the derived helper covered from the module that owns it.
test('the spec phase table matches the entity helper', () => {
  expect(deriveEphemeralPhase({ requestStatus: 'ready', copyCompletedAt: 1 })).toBe('ready');
});
