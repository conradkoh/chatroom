/**
 * Breakout rooms — P2 room-scoped breakout sessions and the access policy.
 *
 * Real DB (`services/backend/test.setup.ts`). Breakout rows are seeded through `t.run` because
 * room creation lands in P3; every assertion goes through a public Convex function (or
 * `startAgent`, the use case the agent start path calls, through `t.run`).
 *
 * Fixture shape: one parent room with two sibling breakout rooms, A and B. Each breakout room
 * has its own room-scoped breakout session token. The owner's web session and CLI session act
 * for the parent's owner. Artifacts and documents (`artifacts.*`, `documents.*`) share the room
 * rule: a breakout session reads and writes only its own room's.
 */

import { FILE_ATTACHMENT_UPLOAD_PATH } from '@workspace/shared/domain/file-attachment';
import type { SessionId } from 'convex-helpers/server/sessions';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { WRITING_STANDARD } from '../prompts/sections/writing-standard';
import { startAgent } from '../src/domain/usecase/agent/start-agent';
import { insertChatroomWithTeam } from '../src/domain/usecase/chatroom/create-chatroom';
import { t } from '../test.setup';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import {
  BREAKOUT_AGENT_POLICY_FUNCTIONS,
  BREAKOUT_SESSION_FUNCTIONS,
} from './auth/breakoutSessionFunctions';
import {
  createDuoTeamChatroom,
  createTestSession,
  registerMachineWithDaemon,
} from '../tests/helpers/integration';

const UPLOAD_SITE_URL = 'https://test.site';
const ATTACHMENT_HEADER = 'X-Chatroom-Attachment-Id';

// `beginUpload` returns a site URL; stub it for every case in this file.
beforeEach(() => {
  vi.stubEnv('CONVEX_SITE_URL', UPLOAD_SITE_URL);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/** POSTs bytes to the real upload HTTP action for `attachmentId`. */
async function postBytes(sessionId: SessionId, attachmentId: string, bytes: Uint8Array) {
  return await t.fetch(FILE_ATTACHMENT_UPLOAD_PATH, {
    method: 'POST',
    headers: {
      'Content-Length': String(bytes.byteLength),
      Authorization: `Bearer ${sessionId}`,
      [ATTACHMENT_HEADER]: attachmentId,
    },
    body: bytes,
  });
}

/** A valid plan document, in the shape `plans.publish` parses. */
const PLAN_MARKDOWN = [
  '# Breakout plan',
  '',
  '## Sources',
  '- test-source',
  '',
  '## Requirements',
  '- Requirement one.',
  '',
  '## Constraints',
  '- None.',
  '',
  '## Phases',
  '- P1 — Phase 1',
  '',
  '## Phase details',
  '',
  '### P1 — Phase 1',
  '',
  '#### Requirements',
  '- Phase 1 requirement.',
  '',
  '#### Constraints',
  '- None.',
  '',
  '#### Acceptance criteria',
  '- Phase 1 acceptance.',
  '',
  '## Remarks',
  'Test plan.',
].join('\n');

/** A valid grounding document, in the shape `groundings.publish` parses. */
const GROUNDING_MARKDOWN = [
  '# Grounding: breakout access',
  '',
  '## Request',
  '- Verify the breakout access matrix. (source: test)',
  '',
  '## Relevant files',
  '- `services/backend/convex/auth/chatroomAccess.ts` — the access matrix, as observed.',
  '',
  '## Entry points',
  '- `requireChatroomAccess` — the single access chokepoint, as observed.',
  '',
  '## Flow',
  '```mermaid',
  'sequenceDiagram',
  '  Agent->>chatrooms: call',
  '```',
  '',
  '## Prior records',
  '- None observed.',
  '',
  '## Not inspected',
  '- None observed.',
].join('\n');

interface ConvexErrorData {
  code?: string;
  message?: string;
}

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

/** Codes that mean the access check refused the call (as opposed to a state error after it). */
const ACCESS_CODES = new Set([
  'ACCESS_DENIED',
  'AUTH_FAILED',
  'NOT_AUTHENTICATED',
  'BREAKOUT_SESSION_NOT_PERMITTED',
  'BREAKOUT_COMMANDS_REQUIRED',
]);

/**
 * Accepts success or any non-access failure, so a state error still proves the access check
 * passed. A resolved result that carries an access code (for example `handoff`, which reports
 * auth failures as a result rather than a throw) counts as a refusal.
 */
async function expectAccepted(promise: Promise<unknown>): Promise<void> {
  try {
    const result = await promise;
    const resultCode = (result as { error?: { code?: string } } | null)?.error?.code;
    expect(
      ACCESS_CODES.has(resultCode ?? ''),
      `resolved with access code ${String(resultCode)}`
    ).toBe(false);
  } catch (error) {
    const code = (error as { data?: ConvexErrorData }).data?.code;
    expect(ACCESS_CODES.has(code ?? ''), `rejected with access code ${String(code)}`).toBe(false);
  }
}

interface BreakoutRoomFixture {
  chatroomId: Id<'chatroom_rooms'>;
  workspaceId: Id<'chatroom_workspaces'>;
  /** The room-scoped breakout session token. */
  breakoutSession: SessionId;
  taskId: Id<'chatroom_tasks'>;
  messageId: Id<'chatroom_messages'>;
  artifactId: Id<'chatroom_artifacts'>;
  /** The version group of the room's seeded artifact. */
  artifactGroupId: string;
  backlogItemId: Id<'chatroom_backlog'>;
  workingDir: string;
}

interface Fixture {
  /** The parent room owner's web session (browser surface). */
  ownerWeb: SessionId;
  /** The parent room owner's CLI session (`chatroom` command on the host). */
  ownerCli: SessionId;
  ownerId: Id<'users'>;
  parentId: Id<'chatroom_rooms'>;
  machineId: string;
  /** An artifact in the parent room, reachable by id from a breakout session via the shared backlog. */
  parentArtifact: { artifactId: Id<'chatroom_artifacts'>; artifactGroupId: string };
  A: BreakoutRoomFixture;
  B: BreakoutRoomFixture;
}

let sequence = 0;

/** Creates a CLI session row for `userId`. The CLI session carries only the user id. */
async function seedCliSession(userId: Id<'users'>, suffix: string): Promise<SessionId> {
  const sessionId = `breakout-cli-${suffix}`;
  await t.run((ctx) =>
    ctx.db.insert('cliSessions', {
      sessionId,
      userId,
      isActive: true,
      createdAt: Date.now(),
    })
  );
  return sessionId as SessionId;
}

/**
 * Seeds one breakout room: the room row (through the single chatroom writer, so its team
 * structure is real), its `scope: 'breakout'` workspace, the primary pointer, the lifecycle row
 * and the room-scoped breakout session.
 */
async function seedBreakoutRoom(input: {
  parentChatroomId: Id<'chatroom_rooms'>;
  ownerId: Id<'users'>;
  machineId: string;
  workingDir: string;
  seedWorkspaceId: Id<'chatroom_workspaces'>;
  suffix: string;
}): Promise<{
  chatroomId: Id<'chatroom_rooms'>;
  workspaceId: Id<'chatroom_workspaces'>;
  breakoutSession: SessionId;
}> {
  const breakoutSession = `breakout-session-${input.suffix}` as SessionId;
  return t.run(async (ctx) => {
    const now = Date.now();
    const chatroomId = await insertChatroomWithTeam(ctx, {
      ownerId: input.ownerId,
      teamStructureId: 'duo',
      name: `Breakout ${input.suffix}`,
      breakoutParentId: input.parentChatroomId,
    });
    const workspaceId = await ctx.db.insert('chatroom_workspaces', {
      chatroomId,
      machineId: input.machineId,
      workingDir: input.workingDir,
      hostname: 'test-host',
      registeredAt: now,
      registeredBy: 'breakout-runtime',
      scope: 'breakout',
    });
    await ctx.db.insert('chatroom_primaryWorkspaces', { chatroomId, workspaceId, updatedAt: now });
    await ctx.db.insert('chatroom_breakoutRooms', {
      chatroomId,
      parentChatroomId: input.parentChatroomId,
      ownerId: input.ownerId,
      machineId: input.machineId,
      clientRequestId: `req-${input.suffix}`,
      seedWorkspaceId: input.seedWorkspaceId,
      containerName: `chatroom-breakout-${chatroomId}`,
      lifecycle: 'running',
      isActive: true,
      runtimeGeneration: 1,
      workingDir: input.workingDir,
      workspaceId,
      createdAt: now,
      lifecycleUpdatedAt: now,
    });
    await ctx.db.insert('chatroom_breakoutSessions', {
      sessionId: breakoutSession,
      chatroomId,
      userId: input.ownerId,
      machineId: input.machineId,
      createdAt: now,
    });
    return { chatroomId, workspaceId, breakoutSession };
  });
}

/** Gives `role` an in-progress task so an agent-authored document write passes the active-task guard. */
async function seedActiveTaskFor(chatroomId: Id<'chatroom_rooms'>, role: string): Promise<void> {
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert('chatroom_tasks', {
      chatroomId,
      createdBy: 'user',
      content: `Document work for ${role}`,
      status: 'in_progress',
      assignedTo: role,
      queuePosition: 0,
      createdAt: now,
      updatedAt: now,
    });
  });
}

/**
 * Builds the per-room fixture through the public API with the owner's sessions: a user message
 * (web session, the only user-message path into a breakout room), a task, an artifact and a
 * backlog item (CLI session). The backlog item lands on the shared parent backlog.
 */
async function buildRoomFixture(
  fixture: { ownerWeb: SessionId; ownerCli: SessionId },
  room: {
    chatroomId: Id<'chatroom_rooms'>;
    workspaceId: Id<'chatroom_workspaces'>;
    breakoutSession: SessionId;
  },
  workingDir: string
): Promise<BreakoutRoomFixture> {
  const sent = await t.mutation(api.messages.sendMessage, {
    sessionId: fixture.ownerWeb,
    chatroomId: room.chatroomId,
    senderRole: 'user',
    content: 'start the work',
    type: 'message',
  });
  const taskCreated = await t.mutation(api.tasks.createTask, {
    sessionId: fixture.ownerCli,
    chatroomId: room.chatroomId,
    content: 'a task',
    createdBy: 'user',
  });
  await seedActiveTaskFor(room.chatroomId, 'planner');
  // Agent-authored writes (`'agent'` policy) on a breakout room come from its room-scoped session.
  const published = await t.mutation(api.documents.publish, {
    sessionId: room.breakoutSession,
    chatroomId: room.chatroomId,
    senderRole: 'planner',
    kind: 'note',
    filename: 'notes.md',
    content: 'notes',
  });
  const artifactId = published.documentId;
  const backlogItemId = await t.mutation(api.backlog.createBacklogItem, {
    sessionId: fixture.ownerCli,
    chatroomId: room.chatroomId,
    content: 'a backlog item',
    createdBy: 'user',
  });
  const artifactRow = await t.run((ctx) => ctx.db.get('chatroom_artifacts', artifactId));
  if (!artifactRow) throw new Error('room artifact missing');
  return {
    chatroomId: room.chatroomId,
    workspaceId: room.workspaceId,
    breakoutSession: room.breakoutSession,
    taskId: taskCreated.taskId,
    messageId: sent,
    artifactId,
    artifactGroupId: artifactRow.artifactGroupId,
    backlogItemId,
    workingDir,
  };
}

/** A parent with an owner, a machine, a primary workspace, and breakout rooms A and B. */
async function seedFixture(): Promise<Fixture> {
  sequence += 1;
  const suffix = `${sequence}-${Date.now().toString(36)}`;
  const machineId = `machine-breakout-${suffix}`;
  const parentWorkingDir = `/work/parent-${suffix}`;

  const { sessionId: ownerWeb } = await createTestSession(`breakout-web-${suffix}`);
  await registerMachineWithDaemon(ownerWeb, machineId);
  await t.mutation(api.machines.refreshCapabilities, {
    sessionId: ownerWeb,
    machineId,
    availableHarnesses: ['claude-sdk'],
    availableModels: {},
    breakout: {
      docker: { state: 'ready' },
      claudeCredential: { configured: true, kind: 'oauth_token' },
      opencodeCredential: { configured: true, kind: 'api_key' },
    },
  });
  const parentId = await createDuoTeamChatroom(ownerWeb);
  const seedWorkspaceId = await t.mutation(api.workspaces.registerWorkspace, {
    sessionId: ownerWeb,
    chatroomId: parentId,
    machineId,
    workingDir: parentWorkingDir,
    hostname: 'test-host',
    registeredBy: 'user',
  });
  const parentRoom = await t.run((ctx) => ctx.db.get('chatroom_rooms', parentId));
  if (!parentRoom) throw new Error('parent room missing');
  const ownerId = parentRoom.ownerId;
  const ownerCli = await seedCliSession(ownerId, suffix);

  // A legacy row (no kind, no authorRole), so the fixture also covers pre-document artifacts.
  const parentArtifactId = await t.run((ctx) =>
    ctx.db.insert('chatroom_artifacts', {
      chatroomId: parentId,
      artifactGroupId: `parent-group-${suffix}`,
      filename: 'parent-notes.md',
      content: 'parent notes',
      version: 1,
      isLatest: true,
      createdBy: 'legacy-writer',
      createdAt: Date.now(),
    })
  );
  const parentArtifactRow = await t.run((ctx) =>
    ctx.db.get('chatroom_artifacts', parentArtifactId)
  );
  if (!parentArtifactRow) throw new Error('parent artifact missing');

  const roomA = await seedBreakoutRoom({
    parentChatroomId: parentId,
    ownerId,
    machineId,
    workingDir: `/work/breakout-a-${suffix}`,
    seedWorkspaceId,
    suffix: `a-${suffix}`,
  });
  const roomB = await seedBreakoutRoom({
    parentChatroomId: parentId,
    ownerId,
    machineId,
    workingDir: `/work/breakout-b-${suffix}`,
    seedWorkspaceId,
    suffix: `b-${suffix}`,
  });

  const A = await buildRoomFixture({ ownerWeb, ownerCli }, roomA, `/work/breakout-a-${suffix}`);
  const B = await buildRoomFixture({ ownerWeb, ownerCli }, roomB, `/work/breakout-b-${suffix}`);

  return {
    ownerWeb,
    ownerCli,
    ownerId,
    parentId,
    machineId,
    parentArtifact: {
      artifactId: parentArtifactId,
      artifactGroupId: parentArtifactRow.artifactGroupId,
    },
    A,
    B,
  };
}

/** Marks a breakout session revoked; the row stays so the token is still known but refused. */
async function revokeBreakoutSession(sessionId: SessionId): Promise<void> {
  await t.run(async (ctx) => {
    const row = await ctx.db
      .query('chatroom_breakoutSessions')
      .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
      .first();
    if (!row) throw new Error(`missing breakout session ${sessionId}`);
    await ctx.db.patch('chatroom_breakoutSessions', row._id, { revokedAt: Date.now() });
  });
}

/** Number of messages in a room, read straight from the table. */
async function countRoomMessages(chatroomId: Id<'chatroom_rooms'>): Promise<number> {
  return t.run(
    async (ctx) =>
      (
        await ctx.db
          .query('chatroom_messages')
          .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
          .collect()
      ).length
  );
}

/** Number of tasks in a room, read straight from the table. */
async function countRoomTasks(chatroomId: Id<'chatroom_rooms'>): Promise<number> {
  return t.run(
    async (ctx) =>
      (
        await ctx.db
          .query('chatroom_tasks')
          .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
          .collect()
      ).length
  );
}

/** Patches the room's lifecycle row, leaving the room row and its breakout session valid. */
async function setRoomLifecycle(
  chatroomId: Id<'chatroom_rooms'>,
  patch: { lifecycle: 'retired' | 'running'; isActive: boolean }
): Promise<void> {
  await t.run(async (ctx) => {
    const row = await ctx.db
      .query('chatroom_breakoutRooms')
      .withIndex('by_chatroomId', (q) => q.eq('chatroomId', chatroomId))
      .first();
    if (!row) throw new Error(`missing breakout room row for ${chatroomId}`);
    await ctx.db.patch('chatroom_breakoutRooms', row._id, patch);
  });
}

describe('breakout session inside its own room', () => {
  let f: Fixture;
  beforeEach(async () => {
    f = await seedFixture();
  });

  test('notifyUser, plan, grounding and handoff succeed on its own room', async () => {
    // The duo preset's entry point is `planner`, so the planner holds the room's task. notify-user
    // only works while the sending role is working a task, so it claims the task first.
    await t.mutation(api.tasks.claimTask, {
      sessionId: f.A.breakoutSession,
      chatroomId: f.A.chatroomId,
      role: 'planner',
      taskId: f.A.taskId,
    });

    const notice = await t.mutation(api.messages.notifyUser, {
      sessionId: f.A.breakoutSession,
      chatroomId: f.A.chatroomId,
      senderRole: 'planner',
      content: 'a note',
    });
    expect(notice.messageId).toBeDefined();

    // Plans are architect-only: the architect claims its own room's task before publishing.
    await seedActiveTaskFor(f.A.chatroomId, 'architect');
    const plan = await t.mutation(api.plans.publish, {
      sessionId: f.A.breakoutSession,
      chatroomId: f.A.chatroomId,
      senderRole: 'architect',
      content: PLAN_MARKDOWN,
    });
    expect(plan.messageId).toBeDefined();

    const grounding = await t.mutation(api.groundings.publish, {
      sessionId: f.A.breakoutSession,
      chatroomId: f.A.chatroomId,
      senderRole: 'planner',
      content: GROUNDING_MARKDOWN,
    });
    expect(grounding.messageId).toBeDefined();

    const handoff = await t.mutation(api.messages.handoff, {
      sessionId: f.A.breakoutSession,
      chatroomId: f.A.chatroomId,
      senderRole: 'planner',
      content: 'done',
      targetRole: 'user',
    });
    expect(handoff.success).toBe(true);
  });

  test('a backlog item created from a breakout room lands on the parent backlog', async () => {
    const itemId = await t.mutation(api.backlog.createBacklogItem, {
      sessionId: f.A.breakoutSession,
      chatroomId: f.A.chatroomId,
      content: 'from the breakout',
      createdBy: 'builder',
    });

    const row = await t.run((ctx) => ctx.db.get('chatroom_backlog', itemId));
    expect(row?.chatroomId).toBe(f.parentId);

    const listed = await t.query(api.backlog.listBacklogItems, {
      sessionId: f.A.breakoutSession,
      chatroomId: f.A.chatroomId,
    });
    expect(listed.map((item) => item._id)).toContain(itemId);
  });

  test('revises, lists, versions and validates its own room’s documents', async () => {
    const revised = await t.mutation(api.documents.revise, {
      sessionId: f.A.breakoutSession,
      chatroomId: f.A.chatroomId,
      documentId: f.A.artifactId,
      senderRole: 'planner',
      content: 'notes v2',
    });
    const newVersionId = revised.documentId;

    const latest = await t.query(api.artifacts.get, {
      sessionId: f.A.breakoutSession,
      artifactId: newVersionId,
    });
    expect(latest?.content).toBe('notes v2');
    expect(latest?.version).toBe(2);

    const versions = await t.query(api.artifacts.getVersions, {
      sessionId: f.A.breakoutSession,
      artifactGroupId: f.A.artifactGroupId,
    });
    expect(versions.map((version) => version.version)).toEqual([2, 1]);

    await expect(
      t.query(api.artifacts.validateArtifactIds, {
        sessionId: f.A.breakoutSession,
        artifactIds: [f.A.artifactId, newVersionId],
      })
    ).resolves.toBe(true);

    const listed = await t.query(api.artifacts.listByChatroom, {
      sessionId: f.A.breakoutSession,
      chatroomId: f.A.chatroomId,
    });
    expect(listed.map((row) => row._id)).toEqual([newVersionId]);
  });

  test('reads its own room’s documents and never the parent’s', async () => {
    const own = await t.query(api.documents.get, {
      sessionId: f.A.breakoutSession,
      chatroomId: f.A.chatroomId,
      documentId: f.A.artifactId,
    });
    expect(own.kind).toBe('note');
    expect(own.ownerRole).toBe('planner');

    const listed = await t.query(api.documents.list, {
      sessionId: f.A.breakoutSession,
      chatroomId: f.A.chatroomId,
    });
    expect(listed.map((row) => row.id)).toEqual([f.A.artifactId]);

    // The parent document exists, but the breakout session may not see it: the room filter wins.
    await expectCode(
      t.query(api.documents.get, {
        sessionId: f.A.breakoutSession,
        chatroomId: f.A.chatroomId,
        documentId: f.parentArtifact.artifactId,
      }),
      'DOCUMENT_NOT_FOUND'
    );
  });

  test('a handoff attaching its own room’s artifact succeeds', async () => {
    const handoff = await t.mutation(api.messages.handoff, {
      sessionId: f.A.breakoutSession,
      chatroomId: f.A.chatroomId,
      senderRole: 'planner',
      content: 'done',
      targetRole: 'user',
      attachedArtifactIds: [f.A.artifactId],
    });

    expect(handoff.success).toBe(true);
    expect(handoff.messageId).not.toBeNull();
    const row = await t.run((ctx) => ctx.db.get('chatroom_messages', handoff.messageId!));
    expect(row?.attachedArtifactIds).toEqual([f.A.artifactId]);
  });
});

describe('breakout handoff file attachments', () => {
  let f: Fixture;
  beforeEach(async () => {
    f = await seedFixture();
  });

  test('a breakout handoff with an attached file uploads and binds it in its own room', async () => {
    const bytes = new TextEncoder().encode('hello');
    const begun = await t.mutation(api.fileAttachments.beginUpload, {
      sessionId: f.A.breakoutSession,
      chatroomId: f.A.chatroomId,
      senderRole: 'planner',
      filename: 'notes.txt',
      sizeBytes: bytes.byteLength,
    });
    expect(begun.uploadUrl.startsWith(UPLOAD_SITE_URL)).toBe(true);

    const posted = await postBytes(f.A.breakoutSession, begun.attachmentId, bytes);
    expect(posted.status).toBe(200);

    const handoff = await t.mutation(api.messages.handoff, {
      sessionId: f.A.breakoutSession,
      chatroomId: f.A.chatroomId,
      senderRole: 'planner',
      content: 'here is the file',
      targetRole: 'user',
      attachedFileIds: [begun.attachmentId],
    });
    expect(handoff.success).toBe(true);

    const message = await t.run((ctx) => ctx.db.get('chatroom_messages', handoff.messageId!));
    expect(message?.attachedFileIds).toEqual([begun.attachmentId]);
    const row = await t.run((ctx) => ctx.db.get('chatroom_fileAttachments', begun.attachmentId));
    expect(row?.status).toBe('attached');
    expect(row?.messageId).toBe(handoff.messageId);
  });

  test('a breakout session cannot reserve an upload for the parent or a sibling room', async () => {
    for (const chatroomId of [f.parentId, f.B.chatroomId]) {
      await expectCode(
        t.mutation(api.fileAttachments.beginUpload, {
          sessionId: f.A.breakoutSession,
          chatroomId,
          senderRole: 'planner',
          filename: 'notes.txt',
          sizeBytes: 5,
        }),
        'ACCESS_DENIED'
      );
    }
  });

  test('the upload POST refuses a breakout session on a parent ticket', async () => {
    const reserved = await t.mutation(api.fileAttachments.beginUpload, {
      sessionId: f.ownerCli,
      chatroomId: f.parentId,
      senderRole: 'planner',
      filename: 'notes.txt',
      sizeBytes: 5,
    });

    const response = await postBytes(
      f.A.breakoutSession,
      reserved.attachmentId,
      new TextEncoder().encode('hello')
    );
    expect(response.status).toBe(403);

    const row = await t.run((ctx) => ctx.db.get('chatroom_fileAttachments', reserved.attachmentId));
    expect(row?.status).toBe('pending_upload');
  });
});

describe('breakout session outside its room', () => {
  let f: Fixture;
  beforeEach(async () => {
    f = await seedFixture();
  });

  test('messages.handoff on the parent is ACCESS_DENIED', async () => {
    await expectCode(
      t.mutation(api.messages.handoff, {
        sessionId: f.A.breakoutSession,
        chatroomId: f.parentId,
        senderRole: 'builder',
        content: 'done',
        targetRole: 'user',
      }),
      'ACCESS_DENIED'
    );
  });

  test('backlog.listBacklogItems on the parent is ACCESS_DENIED', async () => {
    await expectCode(
      t.query(api.backlog.listBacklogItems, {
        sessionId: f.A.breakoutSession,
        chatroomId: f.parentId,
      }),
      'ACCESS_DENIED'
    );
  });

  test('chatrooms.updateTeam on the parent is ACCESS_DENIED, not a policy refusal', async () => {
    await expectCode(
      t.mutation(api.chatrooms.updateTeam, {
        sessionId: f.A.breakoutSession,
        chatroomId: f.parentId,
        teamStructureId: 'duo',
      }),
      'ACCESS_DENIED'
    );
  });

  test('messages.handoff on a sibling breakout room is ACCESS_DENIED', async () => {
    await expectCode(
      t.mutation(api.messages.handoff, {
        sessionId: f.A.breakoutSession,
        chatroomId: f.B.chatroomId,
        senderRole: 'builder',
        content: 'done',
        targetRole: 'user',
      }),
      'ACCESS_DENIED'
    );
  });

  test('documents.revise on a parent document is ACCESS_DENIED', async () => {
    await expectCode(
      t.mutation(api.documents.revise, {
        sessionId: f.A.breakoutSession,
        chatroomId: f.parentId,
        documentId: f.parentArtifact.artifactId,
        senderRole: 'planner',
        content: 'hijacked',
      }),
      'ACCESS_DENIED'
    );

    // The parent artifact is untouched: still exactly one version, same content.
    const parentVersions = await t.run((ctx) =>
      ctx.db
        .query('chatroom_artifacts')
        .withIndex('by_group_latest', (q) =>
          q.eq('artifactGroupId', f.parentArtifact.artifactGroupId)
        )
        .collect()
    );
    expect(parentVersions.map((row) => row.content)).toEqual(['parent notes']);
  });

  test('documents.get and documents.list on the parent are ACCESS_DENIED', async () => {
    await expectCode(
      t.query(api.documents.get, {
        sessionId: f.A.breakoutSession,
        chatroomId: f.parentId,
        documentId: f.parentArtifact.artifactId,
      }),
      'ACCESS_DENIED'
    );
    await expectCode(
      t.query(api.documents.list, { sessionId: f.A.breakoutSession, chatroomId: f.parentId }),
      'ACCESS_DENIED'
    );
    await expectCode(
      t.mutation(api.documents.publish, {
        sessionId: f.A.breakoutSession,
        chatroomId: f.parentId,
        senderRole: 'planner',
        kind: 'note',
        content: 'from the breakout',
      }),
      'ACCESS_DENIED'
    );
  });

  test('artifacts.listByChatroom on the parent is ACCESS_DENIED', async () => {
    await expectCode(
      t.query(api.artifacts.listByChatroom, {
        sessionId: f.A.breakoutSession,
        chatroomId: f.parentId,
      }),
      'ACCESS_DENIED'
    );
  });

  test('artifacts.getVersions on a parent artifact group is ACCESS_DENIED', async () => {
    await expectCode(
      t.query(api.artifacts.getVersions, {
        sessionId: f.A.breakoutSession,
        artifactGroupId: f.parentArtifact.artifactGroupId,
      }),
      'ACCESS_DENIED'
    );
  });

  test('artifacts.validateArtifactIds on a parent artifact is ACCESS_DENIED', async () => {
    await expectCode(
      t.query(api.artifacts.validateArtifactIds, {
        sessionId: f.A.breakoutSession,
        artifactIds: [f.parentArtifact.artifactId],
      }),
      'ACCESS_DENIED'
    );
  });

  test('messages.handoff attaching a parent artifact is ACCESS_DENIED and writes nothing', async () => {
    const messagesBefore = await countRoomMessages(f.A.chatroomId);
    const tasksBefore = await countRoomTasks(f.A.chatroomId);

    await expectCode(
      t.mutation(api.messages.handoff, {
        sessionId: f.A.breakoutSession,
        chatroomId: f.A.chatroomId,
        senderRole: 'planner',
        content: 'done',
        targetRole: 'user',
        attachedArtifactIds: [f.parentArtifact.artifactId],
      }),
      'ACCESS_DENIED'
    );

    expect(await countRoomMessages(f.A.chatroomId)).toBe(messagesBefore);
    expect(await countRoomTasks(f.A.chatroomId)).toBe(tasksBefore);
  });
});

describe('user-only surfaces', () => {
  let f: Fixture;
  beforeEach(async () => {
    f = await seedFixture();
  });

  test('chatrooms.create refuses a breakout session before the session is read', async () => {
    await expectCode(
      t.mutation(api.chatrooms.create, { sessionId: f.A.breakoutSession, teamId: 'duo' }),
      'BREAKOUT_SESSION_NOT_PERMITTED'
    );
  });

  test('machines.refreshCapabilities refuses a breakout session', async () => {
    await expectCode(
      t.mutation(api.machines.refreshCapabilities, {
        sessionId: f.A.breakoutSession,
        machineId: f.machineId,
        availableHarnesses: ['claude-sdk'],
      }),
      'BREAKOUT_SESSION_NOT_PERMITTED'
    );
  });
});

describe('plain CLI and web sessions on a breakout room', () => {
  let f: Fixture;
  beforeEach(async () => {
    f = await seedFixture();
  });

  test('a CLI session cannot hand off from a breakout room', async () => {
    await expectCode(
      t.mutation(api.messages.handoff, {
        sessionId: f.ownerCli,
        chatroomId: f.A.chatroomId,
        senderRole: 'builder',
        content: 'done',
        targetRole: 'user',
      }),
      'BREAKOUT_COMMANDS_REQUIRED'
    );
  });

  test('a CLI user message to a breakout room is BREAKOUT_COMMANDS_REQUIRED', async () => {
    await expectCode(
      t.mutation(api.messages.sendMessage, {
        sessionId: f.ownerCli,
        chatroomId: f.A.chatroomId,
        senderRole: 'user',
        content: 'hi',
        type: 'message',
      }),
      'BREAKOUT_COMMANDS_REQUIRED'
    );
  });

  test('the same user message from the web app succeeds', async () => {
    const messageId = await t.mutation(api.messages.sendMessage, {
      sessionId: f.ownerWeb,
      chatroomId: f.A.chatroomId,
      senderRole: 'user',
      content: 'hi',
      type: 'message',
    });
    expect(typeof messageId).toBe('string');
  });
});

describe('revoked breakout session', () => {
  let f: Fixture;
  beforeEach(async () => {
    f = await seedFixture();
    await revokeBreakoutSession(f.A.breakoutSession);
  });

  test('messages.handoff reports AUTH_FAILED in its result', async () => {
    const result = await t.mutation(api.messages.handoff, {
      sessionId: f.A.breakoutSession,
      chatroomId: f.A.chatroomId,
      senderRole: 'builder',
      content: 'done',
      targetRole: 'user',
    });
    expect(result.success).toBe(false);
    expect(result.error.code).toBe('AUTH_FAILED');
  });

  test('backlog.listBacklogItems fails with AUTH_FAILED', async () => {
    await expectCode(
      t.query(api.backlog.listBacklogItems, {
        sessionId: f.A.breakoutSession,
        chatroomId: f.A.chatroomId,
      }),
      'AUTH_FAILED'
    );
  });

  test('messages.getInitPrompt fails with AUTH_FAILED', async () => {
    await expectCode(
      t.query(api.messages.getInitPrompt, {
        sessionId: f.A.breakoutSession,
        chatroomId: f.A.chatroomId,
        role: 'builder',
      }),
      'AUTH_FAILED'
    );
  });

  test('messages.sendMessage fails with AUTH_FAILED', async () => {
    await expectCode(
      t.mutation(api.messages.sendMessage, {
        sessionId: f.A.breakoutSession,
        chatroomId: f.A.chatroomId,
        senderRole: 'builder',
        content: 'hi',
        type: 'message',
      }),
      'AUTH_FAILED'
    );
  });
});

describe('prompt reads are room-scoped', () => {
  let f: Fixture;
  beforeEach(async () => {
    f = await seedFixture();
  });

  test('prompt reads never leak the parent customization to a breakout session or an unknown session', async () => {
    await t.run((ctx) =>
      ctx.db.insert('chatroom_skillCustomizations', {
        type: 'development_workflow',
        chatroomId: f.parentId,
        ownerId: f.ownerId,
        name: 'Parent workflow',
        content: 'secret customization',
        isEnabled: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    );
    const parentPromptArgs = {
      chatroomId: f.parentId as string,
      role: 'builder',
      teamName: 'duo',
      teamRoles: ['planner', 'builder'],
      teamEntryPoint: 'planner',
    };
    await expectCode(
      t.query(api.prompts.webapp.getAgentPrompt, {
        ...parentPromptArgs,
        sessionId: f.A.breakoutSession,
      }),
      'ACCESS_DENIED'
    );
    await expectCode(
      t.query(api.prompts.webapp.getAgentPrompt, {
        ...parentPromptArgs,
        sessionId: 'no-such-session',
      }),
      'AUTH_FAILED'
    );
  });

  test('the room owner still reads the parent customization', async () => {
    await t.run((ctx) =>
      ctx.db.insert('chatroom_skillCustomizations', {
        type: 'development_workflow',
        chatroomId: f.parentId,
        ownerId: f.ownerId,
        name: 'Parent workflow',
        content: 'secret customization',
        isEnabled: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    );

    await expect(
      t.query(api.prompts.webapp.getAgentPrompt, {
        sessionId: f.ownerCli,
        chatroomId: f.parentId as string,
        role: 'builder',
        teamName: 'duo',
        teamRoles: ['planner', 'builder'],
        teamEntryPoint: 'planner',
      })
    ).resolves.toBe(`secret customization\n\n${WRITING_STANDARD}`);
  });
});

describe('BREAKOUT_SESSION_FUNCTIONS', () => {
  type Actor = BreakoutRoomFixture;
  type Call = (actor: Actor, target: BreakoutRoomFixture) => Promise<unknown>;

  /**
   * One call per listed function. The token comes from `actor`; the room and every id argument
   * come from `target`, so `(A, A)` is the own-room case and `(A, B)` the sibling case.
   */
  const BREAKOUT_CALLS: Record<string, Call> = {
    'agents.getLastSentLaunchRequest': (a, x) =>
      t.query(api.agents.getLastSentLaunchRequest, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        role: 'builder',
      }),
    'chatrooms.get': (a, x) =>
      t.query(api.chatrooms.get, { sessionId: a.breakoutSession, chatroomId: x.chatroomId }),
    'connections.confirmConnectionClosed': (a, x) =>
      t.mutation(api.connections.confirmConnectionClosed, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        role: 'builder',
        connectionId: 'conn-1',
      }),
    'messages.claimMessage': (a, x) =>
      t.mutation(api.messages.claimMessage, {
        sessionId: a.breakoutSession,
        messageId: x.messageId,
        role: 'builder',
      }),
    'messages.getInitPrompt': (a, x) =>
      t.query(api.messages.getInitPrompt, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        role: 'builder',
      }),
    'messages.getTaskDeliveryPrompt': (a, x) =>
      t.query(api.messages.getTaskDeliveryPrompt, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        role: 'builder',
        taskId: x.taskId,
      }),
    'messages.getContextForRole': (a, x) =>
      t.query(api.messages.getContextForRole, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        role: 'builder',
      }),
    'participants.join': (a, x) =>
      t.mutation(api.participants.join, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        role: 'builder',
      }),
    'participants.leave': (a, x) =>
      t.mutation(api.participants.leave, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        role: 'builder',
      }),
    'taskDeliveryReceipts.record': (a, x) =>
      t.mutation(api.taskDeliveryReceipts.record, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        taskId: x.taskId,
        role: 'builder',
        deliveryKind: 'cli_get_next_task',
      }),
    'promptRecords.writeSystemPrompt': (a, x) =>
      t.mutation(api.promptRecords.writeSystemPrompt, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        role: 'builder',
        systemKey: '7d3f2b4a-0c1d-4e5f-8a9b-0c1d2e3f4a5b',
        observedAt: Date.now(),
        body: { kind: 'none' },
      }),
    'promptRecords.writeDeliveredPrompt': (a, x) =>
      t.mutation(api.promptRecords.writeDeliveredPrompt, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        messageId: x.messageId,
        taskId: x.taskId,
        role: 'builder',
        deliveryKind: 'cli_get_next_task',
        attemptId: '7d3f2b4a-0c1d-4e5f-8a9b-0c1d2e3f4a5c',
        observedAt: Date.now(),
        text: 'delivery',
      }),
    'tasks.claimTask': (a, x) =>
      t.mutation(api.tasks.claimTask, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        role: 'builder',
      }),
    'tasks.getPendingTasksForRole': (a, x) =>
      t.query(api.tasks.getPendingTasksForRole, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        role: 'builder',
      }),
    'tasks.readTask': (a, x) =>
      t.mutation(api.tasks.readTask, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        role: 'builder',
        taskId: x.taskId,
      }),
    'tasks.listHistoricalTasks': (a, x) =>
      t.query(api.tasks.listHistoricalTasks, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
      }),
    'messages.handoff': (a, x) =>
      t.mutation(api.messages.handoff, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        senderRole: 'builder',
        content: 'done',
        targetRole: 'user',
      }),
    'messages.notifyUser': (a, x) =>
      t.mutation(api.messages.notifyUser, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        senderRole: 'builder',
        content: 'note',
      }),
    'fileAttachments.beginUpload': (a, x) =>
      t.mutation(api.fileAttachments.beginUpload, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        senderRole: 'planner',
        filename: 'notes.txt',
        sizeBytes: 5,
      }),
    'plans.get': (a, x) =>
      t.query(api.plans.get, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        planId: 'missing-plan',
      }),
    'plans.publish': (a, x) =>
      t.mutation(api.plans.publish, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        senderRole: 'architect',
        content: PLAN_MARKDOWN,
      }),
    'groundings.get': (a, x) =>
      t.query(api.groundings.get, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        groundingId: 'missing-grounding',
      }),
    'groundings.publish': (a, x) =>
      t.mutation(api.groundings.publish, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        senderRole: 'builder',
        content: GROUNDING_MARKDOWN,
      }),
    'backlog.listBacklogItems': (a, x) =>
      t.query(api.backlog.listBacklogItems, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
      }),
    'backlog.createBacklogItem': (a, x) =>
      t.mutation(api.backlog.createBacklogItem, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        content: 'item',
        createdBy: 'builder',
      }),
    'backlog.updateBacklogItem': (a, x) =>
      t.mutation(api.backlog.updateBacklogItem, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        itemId: x.backlogItemId,
        content: 'item v2',
      }),
    'backlog.patchBacklogItem': (a, x) =>
      t.mutation(api.backlog.patchBacklogItem, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        itemId: x.backlogItemId,
        priority: 1,
      }),
    'backlog.closeBacklogItem': (a, x) =>
      t.mutation(api.backlog.closeBacklogItem, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        itemId: x.backlogItemId,
        reason: 'done',
      }),
    'backlog.deleteBacklogItem': (a, x) =>
      t.mutation(api.backlog.deleteBacklogItem, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        itemId: x.backlogItemId,
      }),
    'backlog.completeBacklogItem': (a, x) =>
      t.mutation(api.backlog.completeBacklogItem, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        itemId: x.backlogItemId,
      }),
    'backlog.reopenBacklogItem': (a, x) =>
      t.mutation(api.backlog.reopenBacklogItem, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        itemId: x.backlogItemId,
      }),
    'backlog.markBacklogItemForReview': (a, x) =>
      t.mutation(api.backlog.markBacklogItemForReview, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        itemId: x.backlogItemId,
      }),
    'backlog.getBacklogItemsByIds': (a, x) =>
      t.query(api.backlog.getBacklogItemsByIds, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        itemIds: [x.backlogItemId],
      }),
    'skills.list': (a, x) =>
      t.query(api.skills.list, { sessionId: a.breakoutSession, chatroomId: x.chatroomId }),
    'skills.activate': (a, x) =>
      t.mutation(api.skills.activate, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        skillId: 'code-review',
        role: 'builder',
      }),
    'conversation.listPages': (a, x) =>
      t.query(api.conversation.listPages, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
      }),
    'conversation.listPageMessages': (a, x) =>
      t.query(api.conversation.listPageMessages, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        pageId: x.messageId,
        paginationOpts: { numItems: 10, cursor: null },
      }),
    'messages.sendMessage': (a, x) =>
      t.mutation(api.messages.sendMessage, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        senderRole: 'builder',
        content: 'hi',
        targetRole: 'planner',
        type: 'message',
      }),
    'documents.publish': (a, x) =>
      t.mutation(api.documents.publish, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        senderRole: 'planner',
        kind: 'note',
        content: 'notes',
      }),
    'documents.revise': (a, x) =>
      t.mutation(api.documents.revise, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        documentId: x.artifactId,
        senderRole: 'planner',
        content: 'notes v2',
      }),
    'documents.get': (a, x) =>
      t.query(api.documents.get, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        documentId: x.artifactId,
      }),
    'documents.list': (a, x) =>
      t.query(api.documents.list, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
      }),
    'artifacts.get': (a, x) =>
      t.query(api.artifacts.get, { sessionId: a.breakoutSession, artifactId: x.artifactId }),
    'artifacts.getMany': (a, x) =>
      t.query(api.artifacts.getMany, {
        sessionId: a.breakoutSession,
        artifactIds: [x.artifactId],
      }),
    'artifacts.listByChatroom': (a, x) =>
      t.query(api.artifacts.listByChatroom, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
      }),
    'artifacts.getVersions': (a, x) =>
      t.query(api.artifacts.getVersions, {
        sessionId: a.breakoutSession,
        artifactGroupId: x.artifactGroupId,
      }),
    'artifacts.validateArtifactIds': (a, x) =>
      t.query(api.artifacts.validateArtifactIds, {
        sessionId: a.breakoutSession,
        artifactIds: [x.artifactId],
      }),
    'prompts.webapp.getAgentPrompt': (a, x) =>
      t.query(api.prompts.webapp.getAgentPrompt, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        role: 'builder',
        teamId: 'duo',
        teamName: 'duo',
        teamRoles: ['planner', 'builder'],
        teamEntryPoint: 'planner',
      }),
    'prompts.webapp.getRoleGuidance': (a, x) =>
      t.query(api.prompts.webapp.getRoleGuidance, {
        sessionId: a.breakoutSession,
        chatroomId: x.chatroomId,
        role: 'builder',
        teamId: 'duo',
        teamName: 'duo',
        teamRoles: ['planner', 'builder'],
        teamEntryPoint: 'planner',
      }),
  };

  test('the call table covers the exported list exactly', () => {
    expect(Object.keys(BREAKOUT_CALLS).sort()).toEqual([...BREAKOUT_SESSION_FUNCTIONS].sort());
  });

  describe.each(Object.keys(BREAKOUT_CALLS))('%s', (name) => {
    let f: Fixture;
    beforeEach(async () => {
      f = await seedFixture();
    });

    test('accepts a breakout session on its own room', async () => {
      await expectAccepted(BREAKOUT_CALLS[name]!(f.A, f.A));
    });

    test('rejects a breakout session on another room with ACCESS_DENIED', async () => {
      await expectCode(BREAKOUT_CALLS[name]!(f.A, f.B), 'ACCESS_DENIED');
    });
  });
});

describe('BREAKOUT_AGENT_POLICY_FUNCTIONS', () => {
  type CliCall = (fixture: Fixture) => Promise<unknown>;

  /** One call per agent-policy function, made with the owner's ordinary CLI session. */
  const CLI_CALLS: Record<string, CliCall> = {
    'messages.handoff': (f) =>
      t.mutation(api.messages.handoff, {
        sessionId: f.ownerCli,
        chatroomId: f.A.chatroomId,
        senderRole: 'builder',
        content: 'done',
        targetRole: 'user',
      }),
    'messages.notifyUser': (f) =>
      t.mutation(api.messages.notifyUser, {
        sessionId: f.ownerCli,
        chatroomId: f.A.chatroomId,
        senderRole: 'builder',
        content: 'note',
      }),
    'plans.publish': (f) =>
      t.mutation(api.plans.publish, {
        sessionId: f.ownerCli,
        chatroomId: f.A.chatroomId,
        senderRole: 'planner',
        content: PLAN_MARKDOWN,
      }),
    'groundings.publish': (f) =>
      t.mutation(api.groundings.publish, {
        sessionId: f.ownerCli,
        chatroomId: f.A.chatroomId,
        senderRole: 'planner',
        content: GROUNDING_MARKDOWN,
      }),
    'documents.publish': (f) =>
      t.mutation(api.documents.publish, {
        sessionId: f.ownerCli,
        chatroomId: f.A.chatroomId,
        senderRole: 'planner',
        kind: 'note',
        content: 'notes',
      }),
    'documents.revise': (f) =>
      t.mutation(api.documents.revise, {
        sessionId: f.ownerCli,
        chatroomId: f.A.chatroomId,
        documentId: f.A.artifactId,
        senderRole: 'planner',
        content: 'notes v2',
      }),
  };

  test('the call table covers the exported list exactly', () => {
    expect(Object.keys(CLI_CALLS).sort()).toEqual([...BREAKOUT_AGENT_POLICY_FUNCTIONS].sort());
  });

  describe.each(Object.keys(CLI_CALLS))('%s', (name) => {
    let f: Fixture;
    beforeEach(async () => {
      f = await seedFixture();
    });

    test('refuses a CLI session on a breakout room with BREAKOUT_COMMANDS_REQUIRED', async () => {
      await expectCode(CLI_CALLS[name]!(f), 'BREAKOUT_COMMANDS_REQUIRED');
    });
  });
});

/**
 * Standalone test-page utilities carry no chatroom binding, so there is nothing to authorize per
 * room: a breakout session is refused outright. This table is the behavioural proof of that
 * decision and must list every exported handler in the four modules (3 + 10 + 10 + 4 = 27).
 */
describe('global chatroom utilities fail closed for a breakout session', () => {
  const UTILITY_KEY = 'breakout-utility-key';

  interface UtilityIds {
    attendanceRecordId: Id<'attendanceRecords'>;
    checklistItemId: Id<'checklistItems'>;
    discussionMessageId: Id<'discussionMessages'>;
  }

  type UtilityCall = (session: SessionId, ids: UtilityIds) => Promise<unknown>;

  const GLOBAL_UTILITY_CALLS: Record<string, UtilityCall> = {
    'attendance.recordAttendance': (session) =>
      t.mutation(api.attendance.recordAttendance, {
        sessionId: session,
        name: 'Breakout attendee',
        status: 'attending',
        isManuallyJoined: false,
      }),
    'attendance.deleteAttendanceRecord': (session, ids) =>
      t.mutation(api.attendance.deleteAttendanceRecord, {
        sessionId: session,
        recordId: ids.attendanceRecordId,
      }),
    'attendance.getAttendanceData': (session) =>
      t.query(api.attendance.getAttendanceData, {
        sessionId: session,
        attendanceKey: UTILITY_KEY,
      }),
    'checklists.getChecklistState': (session) =>
      t.query(api.checklists.getChecklistState, { sessionId: session, key: UTILITY_KEY }),
    'checklists.getChecklistItems': (session) =>
      t.query(api.checklists.getChecklistItems, { sessionId: session, key: UTILITY_KEY }),
    'checklists.createChecklist': (session) =>
      t.mutation(api.checklists.createChecklist, {
        sessionId: session,
        key: UTILITY_KEY,
        title: 'Checklist',
      }),
    'checklists.addChecklistItem': (session) =>
      t.mutation(api.checklists.addChecklistItem, {
        sessionId: session,
        checklistKey: UTILITY_KEY,
        text: 'item',
      }),
    'checklists.toggleChecklistItem': (session, ids) =>
      t.mutation(api.checklists.toggleChecklistItem, {
        sessionId: session,
        itemId: ids.checklistItemId,
      }),
    'checklists.deleteChecklistItem': (session, ids) =>
      t.mutation(api.checklists.deleteChecklistItem, {
        sessionId: session,
        itemId: ids.checklistItemId,
      }),
    'checklists.concludeChecklist': (session) =>
      t.mutation(api.checklists.concludeChecklist, {
        sessionId: session,
        checklistKey: UTILITY_KEY,
      }),
    'checklists.reopenChecklist': (session) =>
      t.mutation(api.checklists.reopenChecklist, {
        sessionId: session,
        checklistKey: UTILITY_KEY,
      }),
    'checklists.clearCompletedItems': (session) =>
      t.mutation(api.checklists.clearCompletedItems, {
        sessionId: session,
        checklistKey: UTILITY_KEY,
      }),
    'checklists.reorderChecklistItems': (session, ids) =>
      t.mutation(api.checklists.reorderChecklistItems, {
        sessionId: session,
        checklistKey: UTILITY_KEY,
        itemOrders: [{ itemId: ids.checklistItemId, newOrder: 1 }],
      }),
    'discussions.getDiscussionState': (session) =>
      t.query(api.discussions.getDiscussionState, { sessionId: session, key: UTILITY_KEY }),
    'discussions.getDiscussionMessages': (session) =>
      t.query(api.discussions.getDiscussionMessages, { sessionId: session, key: UTILITY_KEY }),
    'discussions.getDiscussionConclusion': (session) =>
      t.query(api.discussions.getDiscussionConclusion, { sessionId: session, key: UTILITY_KEY }),
    'discussions.getDiscussionsForPresentation': (session) =>
      t.query(api.discussions.getDiscussionsForPresentation, {
        sessionId: session,
        presentationKey: UTILITY_KEY,
      }),
    'discussions.createDiscussion': (session) =>
      t.mutation(api.discussions.createDiscussion, {
        sessionId: session,
        key: UTILITY_KEY,
        title: 'Discussion',
      }),
    'discussions.addDiscussionMessage': (session) =>
      t.mutation(api.discussions.addDiscussionMessage, {
        sessionId: session,
        discussionKey: UTILITY_KEY,
        name: 'Breakout',
        message: 'hello',
      }),
    'discussions.concludeDiscussion': (session) =>
      t.mutation(api.discussions.concludeDiscussion, {
        sessionId: session,
        discussionKey: UTILITY_KEY,
        conclusions: [{ text: 'done', tags: [] }],
      }),
    'discussions.reopenDiscussion': (session) =>
      t.mutation(api.discussions.reopenDiscussion, {
        sessionId: session,
        discussionKey: UTILITY_KEY,
      }),
    'discussions.deleteDiscussionMessage': (session, ids) =>
      t.mutation(api.discussions.deleteDiscussionMessage, {
        sessionId: session,
        messageId: ids.discussionMessageId,
      }),
    'discussions.updateConclusions': (session) =>
      t.mutation(api.discussions.updateConclusions, {
        sessionId: session,
        discussionKey: UTILITY_KEY,
        conclusions: [{ text: 'done', tags: [] }],
      }),
    'presentations.getPresentationState': (session) =>
      t.query(api.presentations.getPresentationState, { sessionId: session, key: UTILITY_KEY }),
    'presentations.setCurrentSlide': (session) =>
      t.mutation(api.presentations.setCurrentSlide, {
        sessionId: session,
        key: UTILITY_KEY,
        slide: 1,
      }),
    'presentations.startPresenting': (session) =>
      t.mutation(api.presentations.startPresenting, { sessionId: session, key: UTILITY_KEY }),
    'presentations.stopPresenting': (session) =>
      t.mutation(api.presentations.stopPresenting, { sessionId: session, key: UTILITY_KEY }),
  };

  /** Alphabetical, because `Object.keys` order is a fixture detail and this list is the contract. */
  const GLOBAL_UTILITY_FUNCTION_NAMES = [
    'attendance.deleteAttendanceRecord',
    'attendance.getAttendanceData',
    'attendance.recordAttendance',
    'checklists.addChecklistItem',
    'checklists.clearCompletedItems',
    'checklists.concludeChecklist',
    'checklists.createChecklist',
    'checklists.deleteChecklistItem',
    'checklists.getChecklistItems',
    'checklists.getChecklistState',
    'checklists.reopenChecklist',
    'checklists.reorderChecklistItems',
    'checklists.toggleChecklistItem',
    'discussions.addDiscussionMessage',
    'discussions.concludeDiscussion',
    'discussions.createDiscussion',
    'discussions.deleteDiscussionMessage',
    'discussions.getDiscussionConclusion',
    'discussions.getDiscussionMessages',
    'discussions.getDiscussionState',
    'discussions.getDiscussionsForPresentation',
    'discussions.reopenDiscussion',
    'discussions.updateConclusions',
    'presentations.getPresentationState',
    'presentations.setCurrentSlide',
    'presentations.startPresenting',
    'presentations.stopPresenting',
  ];

  /** Row counts for the six tables these modules own, so a refusal can be proven write-free. */
  async function countGlobalUtilityRows(): Promise<number[]> {
    return t.run(async (ctx) => [
      (await ctx.db.query('attendanceRecords').collect()).length,
      (await ctx.db.query('checklistState').collect()).length,
      (await ctx.db.query('checklistItems').collect()).length,
      (await ctx.db.query('discussionState').collect()).length,
      (await ctx.db.query('discussionMessages').collect()).length,
      (await ctx.db.query('presentationState').collect()).length,
    ]);
  }

  /** Asserts `call` rejects with `BREAKOUT_SESSION_NOT_PERMITTED`, naming the function on failure. */
  async function expectRefused(name: string, call: Promise<unknown>): Promise<void> {
    const error = await call.then(
      () => null,
      (caught: unknown) => caught
    );
    expect(error, `${name} was not refused`).not.toBeNull();
    expect((error as { data?: ConvexErrorData }).data?.code, name).toBe(
      'BREAKOUT_SESSION_NOT_PERMITTED'
    );
  }

  let f: Fixture;
  let ids: UtilityIds;

  beforeAll(async () => {
    f = await seedFixture();

    // Seed one row per keyed table through the public mutations, so every id argument is real
    // (a malformed id would be rejected by the argument validator before the handler runs).
    const attendanceRecordId = await t.mutation(api.attendance.recordAttendance, {
      sessionId: f.ownerCli,
      name: 'Ada',
      status: 'attending',
      isManuallyJoined: false,
    });
    await t.mutation(api.checklists.createChecklist, {
      sessionId: f.ownerCli,
      key: UTILITY_KEY,
      title: 'Checklist',
    });
    const checklistItemId = await t.mutation(api.checklists.addChecklistItem, {
      sessionId: f.ownerCli,
      checklistKey: UTILITY_KEY,
      text: 'item',
    });
    await t.mutation(api.discussions.createDiscussion, {
      sessionId: f.ownerCli,
      key: UTILITY_KEY,
      title: 'Discussion',
    });
    const discussionMessageId = await t.mutation(api.discussions.addDiscussionMessage, {
      sessionId: f.ownerCli,
      discussionKey: UTILITY_KEY,
      name: 'Ada',
      message: 'hello',
    });

    ids = { attendanceRecordId, checklistItemId, discussionMessageId };
  });

  test('the table covers every exported handler', () => {
    expect(Object.keys(GLOBAL_UTILITY_CALLS).sort()).toEqual(GLOBAL_UTILITY_FUNCTION_NAMES);
  });

  test('refuses a breakout session on every handler and writes no row', async () => {
    const before = await countGlobalUtilityRows();

    for (const [name, call] of Object.entries(GLOBAL_UTILITY_CALLS)) {
      await expectRefused(name, call(f.A.breakoutSession, ids));
    }

    expect(await countGlobalUtilityRows()).toEqual(before);
  });

  test('an ordinary CLI session still reaches the same utilities', async () => {
    // Proves the guard is breakout-only: the same calls with a non-breakout session are not refused
    // with an access code (they may still fail on state, which is irrelevant here).
    await expectAccepted(
      t.query(api.checklists.getChecklistState, { sessionId: f.ownerCli, key: UTILITY_KEY })
    );
    await expectAccepted(
      t.query(api.discussions.getDiscussionMessages, { sessionId: f.ownerCli, key: UTILITY_KEY })
    );
    await expectAccepted(
      t.query(api.presentations.getPresentationState, { sessionId: f.ownerCli, key: UTILITY_KEY })
    );
    await expectAccepted(
      t.query(api.attendance.getAttendanceData, {
        sessionId: f.ownerCli,
        attendanceKey: UTILITY_KEY,
      })
    );
  });
});

describe('retired breakout room', () => {
  let f: Fixture;
  beforeEach(async () => {
    f = await seedFixture();
  });

  test('a valid breakout session is denied on a retired room', async () => {
    await setRoomLifecycle(f.A.chatroomId, { lifecycle: 'retired', isActive: false });

    await expectCode(
      t.query(api.backlog.listBacklogItems, {
        sessionId: f.A.breakoutSession,
        chatroomId: f.A.chatroomId,
      }),
      'ACCESS_DENIED'
    );
  });

  test('a valid breakout session is denied when the room row is not active', async () => {
    await setRoomLifecycle(f.A.chatroomId, { lifecycle: 'running', isActive: false });

    await expectCode(
      t.query(api.artifacts.listByChatroom, {
        sessionId: f.A.breakoutSession,
        chatroomId: f.A.chatroomId,
      }),
      'ACCESS_DENIED'
    );
  });
});

describe('agent start guard for breakout rooms', () => {
  let f: Fixture;
  beforeEach(async () => {
    f = await seedFixture();
  });

  test('applyConfig rejects an unsupported harness with BREAKOUT_HARNESS_UNSUPPORTED', async () => {
    await expectCode(
      t.mutation(api.agents.applyConfig, {
        sessionId: f.ownerCli,
        chatroomId: f.A.chatroomId,
        role: 'builder',
        agentHarness: 'cursor-sdk',
        model: 'anthropic/claude-sonnet-4',
      }),
      'BREAKOUT_HARNESS_UNSUPPORTED'
    );
  });

  test('applyConfig rejects a retired breakout room with BREAKOUT_ROOM_RETIRED', async () => {
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('chatroom_breakoutRooms')
        .withIndex('by_chatroomId', (q) => q.eq('chatroomId', f.A.chatroomId))
        .first();
      if (!row) throw new Error('missing breakout room row');
      await ctx.db.patch('chatroom_breakoutRooms', row._id, {
        lifecycle: 'retired',
        isActive: false,
      });
    });
    await expectCode(
      t.mutation(api.agents.applyConfig, {
        sessionId: f.ownerCli,
        chatroomId: f.A.chatroomId,
        role: 'builder',
        agentHarness: 'claude-sdk',
        model: 'anthropic/claude-sonnet-4',
      }),
      'BREAKOUT_ROOM_RETIRED'
    );
  });

  test('applyConfig rejects a wrong machine with BREAKOUT_MACHINE_MISMATCH', async () => {
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('chatroom_breakoutRooms')
        .withIndex('by_chatroomId', (q) => q.eq('chatroomId', f.A.chatroomId))
        .first();
      if (!row) throw new Error('missing breakout room row');
      await ctx.db.patch('chatroom_breakoutRooms', row._id, { machineId: 'some-other-machine' });
    });
    await expectCode(
      t.mutation(api.agents.applyConfig, {
        sessionId: f.ownerCli,
        chatroomId: f.A.chatroomId,
        role: 'builder',
        agentHarness: 'claude-sdk',
        model: 'anthropic/claude-sonnet-4',
      }),
      'BREAKOUT_MACHINE_MISMATCH'
    );
  });

  test('startAgent applies the same guards, first, before the capability lookup', async () => {
    const machine = await t.run((ctx) =>
      ctx.db
        .query('chatroom_machines')
        .withIndex('by_machineId', (q) => q.eq('machineId', f.machineId))
        .first()
    );
    if (!machine) throw new Error('missing machine');
    await expectCode(
      t.run((ctx) =>
        startAgent(
          ctx,
          {
            machineId: f.machineId,
            chatroomId: f.A.chatroomId,
            role: 'builder',
            userId: f.ownerId,
            model: 'anthropic/claude-sonnet-4',
            agentHarness: 'cursor-sdk',
            workingDir: f.A.workingDir,
            reason: 'user.start',
          },
          machine
        )
      ),
      'BREAKOUT_HARNESS_UNSUPPORTED'
    );
  });
});

describe('host-execution guard for breakout rooms', () => {
  let f: Fixture;
  beforeEach(async () => {
    f = await seedFixture();
  });

  test('commands.runCommand refuses a breakout workspace before the command lookup', async () => {
    await expectCode(
      t.mutation(api.commands.runCommand, {
        sessionId: f.ownerCli,
        machineId: f.machineId,
        workingDir: f.A.workingDir,
        commandName: 'dev',
        script: 'vite',
      }),
      'BREAKOUT_FEATURE_UNAVAILABLE'
    );
  });

  test('agentic query submit refuses a breakout workspace', async () => {
    const queryId = await t.run((ctx) =>
      ctx.db.insert('chatroom_agenticQueries', {
        workspaceId: f.A.workspaceId,
        status: 'draft',
        mode: 'ask',
        title: 'q',
        createdBy: f.ownerId,
        createdAt: Date.now(),
        lastActiveAt: Date.now(),
      })
    );
    await expectCode(
      t.mutation(api.web.agenticQuery.mutations.submit, {
        sessionId: f.ownerCli,
        queryId,
        message: 'hi',
        harnessName: 'claude-sdk',
      }),
      'BREAKOUT_FEATURE_UNAVAILABLE'
    );
  });

  test('agentic query submitFollowUp refuses a breakout workspace', async () => {
    const queryId = await t.run((ctx) =>
      ctx.db.insert('chatroom_agenticQueries', {
        workspaceId: f.A.workspaceId,
        status: 'complete',
        mode: 'ask',
        title: 'q',
        createdBy: f.ownerId,
        createdAt: Date.now(),
        lastActiveAt: Date.now(),
      })
    );
    await expectCode(
      t.mutation(api.web.agenticQuery.mutations.submitFollowUp, {
        sessionId: f.ownerCli,
        queryId,
        message: 'and then?',
        harnessName: 'claude-sdk',
      }),
      'BREAKOUT_FEATURE_UNAVAILABLE'
    );
  });
});
