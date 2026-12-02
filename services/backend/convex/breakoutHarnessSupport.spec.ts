/**
 * Provider credentials, the room harness rule and the model-option source (P1).
 *
 * Real DB (`services/backend/test.setup.ts`). Everything is driven through public Convex functions;
 * `t.run` only seeds or reads rows that no public function exposes (the capability row shape).
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import type { AgentHarness } from '../src/domain/entities/agent';
import { BREAKOUT_CREDENTIAL_COMMANDS } from '../src/domain/entities/breakout-room';
import { t } from '../test.setup';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import {
  createDuoTeamChatroom,
  createTestSession,
  registerMachineWithDaemon,
} from '../tests/helpers/integration';

interface ConvexErrorData {
  code?: string;
  message?: string;
  fields?: string[];
}

/** The canonical harness vocabulary: the guard is fed real ids, never a local copy. */
type Harness = AgentHarness;

/** Assert the call rejects with `code` and return its payload. */
async function expectCode(promise: Promise<unknown>, code: string): Promise<ConvexErrorData> {
  try {
    await promise;
  } catch (error) {
    const data = (error as { data?: ConvexErrorData }).data;
    expect(data?.code).toBe(code);
    return data ?? {};
  }
  throw new Error(`Expected ${code}, but the call succeeded`);
}

/** Lets the next write land on a distinct millisecond, so a changed timestamp is observable. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 2));

/** Row counts for every table a refused room create could write to. */
async function snapshotWrites(): Promise<Record<string, number>> {
  return t.run(async (ctx) => ({
    chatroom_rooms: (await ctx.db.query('chatroom_rooms').collect()).length,
    chatroom_breakoutRooms: (await ctx.db.query('chatroom_breakoutRooms').collect()).length,
    chatroom_machineCommandInbox: (await ctx.db.query('chatroom_machineCommandInbox').collect())
      .length,
  }));
}

/**
 * A registered machine with a host harness report, a primary workspace on a parent chatroom and a
 * breakout capability report. `opencode: undefined` omits the field, like a CLI written before PR 3.
 */
async function seedMachine(input: {
  sessionId: SessionId;
  suffix: string;
  hostHarnesses?: Harness[];
  claude?: boolean;
  opencode?: boolean | undefined;
}): Promise<{ machineId: string; parentId: Id<'chatroom_rooms'> }> {
  const machineId = `machine-hs-${input.suffix}`;
  await registerMachineWithDaemon(input.sessionId, machineId);
  await t.mutation(api.machines.refreshCapabilities, {
    sessionId: input.sessionId,
    machineId,
    availableHarnesses: input.hostHarnesses ?? ['claude-sdk'],
    availableModels: {},
    breakout: {
      docker: { state: 'ready' },
      claudeCredential: { configured: input.claude ?? false },
      ...(input.opencode === undefined
        ? {}
        : { opencodeCredential: { configured: input.opencode } }),
    },
  });
  const parentId = await createDuoTeamChatroom(input.sessionId);
  const workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
    sessionId: input.sessionId,
    chatroomId: parentId,
    machineId,
    workingDir: `/work/hs-${input.suffix}`,
    hostname: 'test-host',
    registeredBy: 'user',
  });
  await t.mutation(api.workspaces.setPrimaryWorkspaceForChatroom, {
    sessionId: input.sessionId,
    chatroomId: parentId,
    workspaceId,
  });
  return { machineId, parentId };
}

/** Create a breakout room through the public gate, then report it running with a workspace. */
async function createRunningRoom(input: {
  sessionId: SessionId;
  machineId: string;
  parentId: Id<'chatroom_rooms'>;
  suffix: string;
}): Promise<Id<'chatroom_rooms'>> {
  const { chatroomId } = await t.mutation(api.breakoutRooms.createBreakoutRoom, {
    sessionId: input.sessionId,
    parentChatroomId: input.parentId,
    clientRequestId: `req-${input.suffix}`,
  });
  await t.mutation(api.breakoutRooms.writeBreakoutRuntimeReport, {
    sessionId: input.sessionId,
    machineId: input.machineId,
    chatroomId,
    generation: 1,
    report: { kind: 'running', workingDir: `/work/room-${input.suffix}`, imageRef: 'img:1' },
  });
  return chatroomId;
}

/** The room-scoped session a running room's container holds (one live credential per room). */
async function roomSessionOf(input: {
  sessionId: SessionId;
  machineId: string;
  chatroomId: Id<'chatroom_rooms'>;
}): Promise<SessionId> {
  const created = await t.mutation(api.breakoutRooms.createBreakoutRuntimeSession, {
    sessionId: input.sessionId,
    machineId: input.machineId,
    chatroomId: input.chatroomId,
    generation: 1,
  });
  return created.sessionId as SessionId;
}

async function launchRequestsFor(chatroomId: Id<'chatroom_rooms'>) {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_agentLastSentLaunchRequests')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect()
  );
}

async function capabilityOf(machineId: string) {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_machineBreakoutCapabilities')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .first()
  );
}

function applyConfig(
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  agentHarness: Harness,
  model = 'opencode-go/glm-4.6'
) {
  return t.mutation(api.agents.applyConfig, {
    sessionId,
    chatroomId,
    role: 'builder',
    agentHarness,
    model,
  });
}

describe('breakout availability by provider credential', () => {
  test('an OpenCode-only machine can create a breakout room', async () => {
    const { sessionId } = await createTestSession('hs-avail-opencode');
    const { machineId, parentId } = await seedMachine({
      sessionId,
      suffix: 'avail-opencode',
      claude: false,
      opencode: true,
    });

    const availability = await t.query(api.breakoutRooms.getBreakoutAvailability, {
      sessionId,
      parentChatroomId: parentId,
    });
    expect(availability).toMatchObject({
      canCreate: true,
      machineId,
      credentials: {
        anthropic: { configured: false },
        opencode: { configured: true },
      },
    });
    expect(availability.blockedReason).toBeUndefined();
    expect(availability.credentialCommands).toEqual(BREAKOUT_CREDENTIAL_COMMANDS);

    const { chatroomId } = await t.mutation(api.breakoutRooms.createBreakoutRoom, {
      sessionId,
      parentChatroomId: parentId,
      clientRequestId: 'req-avail-opencode',
    });
    const room = await t.run((ctx) => ctx.db.get('chatroom_rooms', chatroomId));
    expect(room?.breakoutParentId).toBe(parentId);
  });

  test('a Claude-only machine can create a breakout room', async () => {
    const { sessionId } = await createTestSession('hs-avail-claude');
    const { parentId } = await seedMachine({
      sessionId,
      suffix: 'avail-claude',
      claude: true,
      opencode: false,
    });

    const availability = await t.query(api.breakoutRooms.getBreakoutAvailability, {
      sessionId,
      parentChatroomId: parentId,
    });
    expect(availability.canCreate).toBe(true);
    expect(availability.blockedReason).toBeUndefined();
  });

  test('a machine with neither credential refuses with no writes', async () => {
    const { sessionId } = await createTestSession('hs-avail-neither');
    const { parentId } = await seedMachine({
      sessionId,
      suffix: 'avail-neither',
      claude: false,
      opencode: false,
    });

    const availability = await t.query(api.breakoutRooms.getBreakoutAvailability, {
      sessionId,
      parentChatroomId: parentId,
    });
    expect(availability).toMatchObject({
      canCreate: false,
      blockedReason: 'no_breakout_credential',
    });

    const before = await snapshotWrites();
    await expectCode(
      t.mutation(api.breakoutRooms.createBreakoutRoom, {
        sessionId,
        parentChatroomId: parentId,
        clientRequestId: 'req-avail-neither',
      }),
      'BREAKOUT_HARNESS_CREDENTIAL_MISSING'
    );
    expect(await snapshotWrites()).toEqual(before);
  });
});

describe('breakout capability credential slots', () => {
  test('an opencodeCredential report is stored, and an identical report does not rewrite the row', async () => {
    const { sessionId } = await createTestSession('hs-cap-upsert');
    const machineId = 'machine-hs-cap-upsert';
    await registerMachineWithDaemon(sessionId, machineId);
    const report = {
      docker: { state: 'ready' as const },
      claudeCredential: { configured: false },
      opencodeCredential: { configured: true, kind: 'api_key' as const },
    };
    await t.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId,
      availableHarnesses: ['claude-sdk'],
      availableModels: {},
      breakout: report,
    });
    expect((await capabilityOf(machineId))?.opencodeCredential).toEqual({
      configured: true,
      kind: 'api_key',
    });

    const first = await capabilityOf(machineId);
    await settle();
    await t.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId,
      availableHarnesses: ['claude-sdk'],
      availableModels: {},
      breakout: report,
    });
    const second = await capabilityOf(machineId);
    expect(second?.checkedAt).toBe(first?.checkedAt);
    expect(second?.updatedAt).toBe(first?.updatedAt);
  });

  test('a row written without opencodeCredential reads as not configured and is not rewritten by an old report', async () => {
    const { sessionId } = await createTestSession('hs-cap-old');
    const machineId = 'machine-hs-cap-old';
    await registerMachineWithDaemon(sessionId, machineId);
    const now = Date.now();
    // A row as written before PR 3: no opencodeCredential field at all.
    await t.run((ctx) =>
      ctx.db.insert('chatroom_machineBreakoutCapabilities', {
        machineId,
        docker: { state: 'ready' },
        claudeCredential: { configured: true, kind: 'oauth_token' },
        checkedAt: now,
        updatedAt: now,
      })
    );
    const before = await capabilityOf(machineId);
    await settle();
    await t.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId,
      availableHarnesses: ['claude-sdk'],
      availableModels: {},
      breakout: {
        docker: { state: 'ready' },
        claudeCredential: { configured: true, kind: 'oauth_token' },
      },
    });
    const after = await capabilityOf(machineId);
    expect(after?.checkedAt).toBe(before?.checkedAt);
    expect(after?.updatedAt).toBe(before?.updatedAt);
    expect(after?.opencodeCredential).toBeUndefined();

    const { parentId } = await seedMachineWorkspace(sessionId, machineId, 'old-report');
    const availability = await t.query(api.breakoutRooms.getBreakoutAvailability, {
      sessionId,
      parentChatroomId: parentId,
    });
    expect(availability.credentials.opencode.configured).toBe(false);
    expect(availability.credentials.anthropic.configured).toBe(true);
  });
});

/** Gives an already-registered machine a primary workspace on a fresh parent chatroom. */
async function seedMachineWorkspace(sessionId: SessionId, machineId: string, suffix: string) {
  const parentId = await createDuoTeamChatroom(sessionId);
  const workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
    sessionId,
    chatroomId: parentId,
    machineId,
    workingDir: `/work/hs-${suffix}`,
    hostname: 'test-host',
    registeredBy: 'user',
  });
  await t.mutation(api.workspaces.setPrimaryWorkspaceForChatroom, {
    sessionId,
    chatroomId: parentId,
    workspaceId,
  });
  return { parentId };
}

describe('breakout credential status mutation', () => {
  test('without a provider it patches the anthropic slot only', async () => {
    const { sessionId } = await createTestSession('hs-status-default');
    const { machineId } = await seedMachine({
      sessionId,
      suffix: 'status-default',
      claude: true,
      opencode: true,
    });

    await t.mutation(api.breakoutRooms.updateMachineBreakoutCredentialStatus, {
      sessionId,
      machineId,
      configured: false,
    });
    const row = await capabilityOf(machineId);
    expect(row?.claudeCredential.configured).toBe(false);
    expect(row?.opencodeCredential?.configured).toBe(true);
  });

  test('with provider opencode it patches the opencode slot only', async () => {
    const { sessionId } = await createTestSession('hs-status-provider');
    const { machineId } = await seedMachine({
      sessionId,
      suffix: 'status-provider',
      claude: true,
      opencode: true,
    });

    await t.mutation(api.breakoutRooms.updateMachineBreakoutCredentialStatus, {
      sessionId,
      machineId,
      provider: 'opencode',
      configured: false,
    });
    const row = await capabilityOf(machineId);
    expect(row?.opencodeCredential?.configured).toBe(false);
    expect(row?.claudeCredential.configured).toBe(true);
  });

  // The guard is what makes this refusal explicit and stable. A breakout session already fails
  // with NOT_AUTHENTICATED today (requireSession never resolves chatroom_breakoutSessions), so the
  // assertion pins the guard's own code, not the incidental auth failure.
  test('a breakout session is refused and writes no row', async () => {
    const { sessionId } = await createTestSession('hs-status-breakout');
    const { machineId, parentId } = await seedMachine({
      sessionId,
      suffix: 'status-breakout',
      claude: false,
      // One configured provider, so the room can be created through the public gate.
      opencode: true,
    });
    const chatroomId = await createRunningRoom({
      sessionId,
      machineId,
      parentId,
      suffix: 'status-breakout',
    });
    const roomSession = await roomSessionOf({ sessionId, machineId, chatroomId });
    const before = await capabilityOf(machineId);

    await expectCode(
      t.mutation(api.breakoutRooms.updateMachineBreakoutCredentialStatus, {
        sessionId: roomSession,
        machineId,
        provider: 'anthropic',
        configured: true,
      }),
      'BREAKOUT_SESSION_NOT_PERMITTED'
    );

    const after = await capabilityOf(machineId);
    expect(after).toEqual(before);
    expect(after?.claudeCredential.configured).toBe(false);
  });

  test('the machine owner session still writes both provider slots', async () => {
    const { sessionId } = await createTestSession('hs-status-owner');
    const { machineId } = await seedMachine({
      sessionId,
      suffix: 'status-owner',
      claude: false,
      opencode: false,
    });

    await t.mutation(api.breakoutRooms.updateMachineBreakoutCredentialStatus, {
      sessionId,
      machineId,
      provider: 'anthropic',
      configured: true,
    });
    await t.mutation(api.breakoutRooms.updateMachineBreakoutCredentialStatus, {
      sessionId,
      machineId,
      provider: 'opencode',
      configured: true,
    });

    const row = await capabilityOf(machineId);
    expect(row?.claudeCredential.configured).toBe(true);
    expect(row?.opencodeCredential?.configured).toBe(true);
  });
});

describe('room harness rule', () => {
  test('a room accepts opencode-sdk and pi-sdk when the room image carries the provider credential, though the host lists only claude-sdk', async () => {
    const { sessionId } = await createTestSession('hs-rule-accept');
    const { machineId, parentId } = await seedMachine({
      sessionId,
      suffix: 'rule-accept',
      hostHarnesses: ['claude-sdk'],
      claude: true,
      opencode: true,
    });

    const opencodeRoom = await createRunningRoom({
      sessionId,
      machineId,
      parentId,
      suffix: 'rule-accept-opencode',
    });
    const saved = await applyConfig(sessionId, opencodeRoom, 'opencode-sdk');
    expect(saved).toMatchObject({ outcome: 'saved' });
    const opencodeRequests = await launchRequestsFor(opencodeRoom);
    expect(opencodeRequests).toHaveLength(1);
    expect(opencodeRequests[0]?.agentHarness).toBe('opencode-sdk');

    const piRoom = await createRunningRoom({
      sessionId,
      machineId,
      parentId,
      suffix: 'rule-accept-pi',
    });
    const piSaved = await applyConfig(sessionId, piRoom, 'pi-sdk');
    expect(piSaved).toMatchObject({ outcome: 'saved' });
    expect((await launchRequestsFor(piRoom))[0]?.agentHarness).toBe('pi-sdk');

    const claudeRoom = await createRunningRoom({
      sessionId,
      machineId,
      parentId,
      suffix: 'rule-accept-claude',
    });
    const claudeSaved = await applyConfig(sessionId, claudeRoom, 'claude-sdk');
    expect(claudeSaved).toMatchObject({ outcome: 'saved' });
    expect((await launchRequestsFor(claudeRoom))[0]?.agentHarness).toBe('claude-sdk');
  });

  test('a room harness without its provider credential is refused and writes no launch request', async () => {
    const { sessionId } = await createTestSession('hs-rule-refuse');
    const { machineId, parentId } = await seedMachine({
      sessionId,
      suffix: 'rule-refuse',
      hostHarnesses: ['claude-sdk'],
      claude: true,
      opencode: false,
    });
    const room = await createRunningRoom({ sessionId, machineId, parentId, suffix: 'rule-refuse' });

    await expectCode(
      applyConfig(sessionId, room, 'opencode-sdk'),
      'BREAKOUT_HARNESS_CREDENTIAL_MISSING'
    );
    expect(await launchRequestsFor(room)).toHaveLength(0);
  });

  test('a main room refuses a harness the host does not list, even with a provider credential', async () => {
    const { sessionId } = await createTestSession('hs-rule-main');
    const { parentId } = await seedMachine({
      sessionId,
      suffix: 'rule-main',
      hostHarnesses: ['claude-sdk'],
      claude: true,
      opencode: true,
    });

    await expectCode(
      applyConfig(sessionId, parentId, 'opencode-sdk'),
      'AGENT_CONFIG_HARNESS_UNAVAILABLE'
    );
  });

  test('cursor-sdk is still refused for a room, with a provider credential stored', async () => {
    const { sessionId } = await createTestSession('hs-rule-cursor');
    const { machineId, parentId } = await seedMachine({
      sessionId,
      suffix: 'rule-cursor',
      hostHarnesses: ['claude-sdk', 'cursor-sdk'],
      claude: true,
      opencode: true,
    });
    const room = await createRunningRoom({ sessionId, machineId, parentId, suffix: 'rule-cursor' });

    await expectCode(applyConfig(sessionId, room, 'cursor-sdk'), 'BREAKOUT_HARNESS_UNSUPPORTED');
  });

  test('a main room saves antigravity-sdk when the host reports it', async () => {
    const { sessionId } = await createTestSession('hs-rule-antigravity-main');
    const { parentId } = await seedMachine({
      sessionId,
      suffix: 'rule-antigravity-main',
      hostHarnesses: ['antigravity-sdk'],
      claude: false,
      opencode: false,
    });

    const saved = await applyConfig(sessionId, parentId, 'antigravity-sdk', 'gemini-4-hydrogen');
    expect(saved).toMatchObject({ outcome: 'saved' });
  });

  test('antigravity-sdk is refused for a room even when the host reports it and both credentials are stored', async () => {
    const { sessionId } = await createTestSession('hs-rule-antigravity');
    const { machineId, parentId } = await seedMachine({
      sessionId,
      suffix: 'rule-antigravity',
      hostHarnesses: ['antigravity-sdk'],
      claude: true,
      opencode: true,
    });
    const room = await createRunningRoom({
      sessionId,
      machineId,
      parentId,
      suffix: 'rule-antigravity',
    });

    await expectCode(
      applyConfig(sessionId, room, 'antigravity-sdk', 'gemini-4-hydrogen'),
      'BREAKOUT_HARNESS_UNSUPPORTED'
    );
    expect(await launchRequestsFor(room)).toHaveLength(0);
  });

  test('getAgentModelOptions lists the room image harnesses for a room and the host list for a main room', async () => {
    const { sessionId } = await createTestSession('hs-rule-options');
    const { machineId, parentId } = await seedMachine({
      sessionId,
      suffix: 'rule-options',
      hostHarnesses: ['claude-sdk'],
      claude: true,
      opencode: true,
    });
    const room = await createRunningRoom({
      sessionId,
      machineId,
      parentId,
      suffix: 'rule-options',
    });

    const roomOptions = await t.query(api.agents.getAgentModelOptions, {
      sessionId,
      chatroomId: room,
      teamId: 'duo',
      role: 'builder',
    });
    expect(roomOptions.harnesses.map((h) => h.harness)).toEqual([
      'claude-sdk',
      'opencode-sdk',
      'pi-sdk',
    ]);

    const parentOptions = await t.query(api.agents.getAgentModelOptions, {
      sessionId,
      chatroomId: parentId,
      teamId: 'duo',
      role: 'builder',
    });
    expect(parentOptions.harnesses.map((h) => h.harness)).toEqual(['claude-sdk']);
  });
});
