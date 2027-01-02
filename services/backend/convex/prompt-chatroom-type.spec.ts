/**
 * Prompt chatroom type — the prompt-query contract.
 *
 * Every prompt states the current chatroom id once. Only an ephemeral chatroom
 * prompt advertises `chatroom complete`; a main chatroom prompt carries no
 * completion heading, command, or after-effect.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { WRITING_STANDARD } from '../prompts/sections/writing-standard';
import { EPHEMERAL_START_STEPS } from '../src/domain/entities/ephemeral-start';
import { DEVELOPMENT_WORKFLOW_CUSTOMIZATION_TYPE } from '../src/domain/types/skills';
import { t } from '../test.setup';
import { createTestSession } from '../tests/helpers/machine-credentials';

const T0 = 1_800_000_000_000;
const ROLE = 'planner';
const CONVEX_URL = 'http://127.0.0.1:3210';

const COMPLETION_HEADING = '**Mark the current ephemeral chatroom complete:**';
const SHARED_SENTENCE =
  'This command completes the chatroom and stops its agents. Stop the session after a successful completion.';
const CLI_AFTER_EFFECT =
  'Send no handoff. Run no further `get-next-task`. This is the one case that overrides the mandatory handoff and the `get-next-task` loop.';
const MAIN_FORBIDDEN = [
  COMPLETION_HEADING,
  'chatroom complete',
  'Stop the session after a successful completion',
  'overrides the mandatory handoff',
] as const;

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

async function owner(label: string): Promise<Owner> {
  const { sessionId, userId } = await createTestSession(label);
  return { sessionId, userId };
}

function countOccurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

/** The specification of the chatroom id line. Written here so the test cannot drift with the code. */
function expectedChatroomIdLine(chatroomId: string): string {
  return `**Chatroom ID:** \`${chatroomId}\``;
}

function teamArgs(session: Owner, chatroomId: Id<'chatroom_rooms'>) {
  return {
    sessionId: session.sessionId,
    chatroomId,
    role: ROLE,
    teamId: 'duo',
    teamName: 'Duo Team',
    teamRoles: ['planner', 'builder'],
    teamEntryPoint: 'planner',
    convexUrl: CONVEX_URL,
  };
}

/** A main room and a ready ephemeral child with a copied workspace. */
async function seedRooms(
  session: Owner,
  label: string
): Promise<{ mainId: Id<'chatroom_rooms'>; childId: Id<'chatroom_rooms'> }> {
  const hostId = `host-${label}`;
  const machineId = `machine-${label}`;
  const mainId = await t.run((ctx) =>
    ctx.db.insert('chatroom_rooms', {
      status: 'active',
      ownerId: session.userId,
      name: label,
      type: 'main',
    })
  );
  await t.run((ctx) =>
    ctx.db.insert('chatroom_machines', {
      machineId,
      userId: session.userId,
      hostname: 'proof-host',
      os: 'darwin',
      registeredAt: T0,
    })
  );
  const workspaceId = await t.run((ctx) =>
    ctx.db.insert('chatroom_workspaces', {
      chatroomId: mainId,
      machineId,
      workingDir: '/Users/proof/repo',
      hostname: 'proof-host',
      registeredAt: T0,
      registeredBy: 'user',
    })
  );
  await t.run((ctx) =>
    ctx.db.insert('chatroom_primaryWorkspaces', {
      chatroomId: mainId,
      workspaceId,
      updatedAt: T0,
    })
  );
  await t.run((ctx) =>
    ctx.db.insert('chatroom_fleetHosts', {
      userId: session.userId,
      fleetHostId: hostId,
      hostName: hostId,
      servedMachineId: machineId,
      lastSeenAt: T0,
      createdAt: T0,
    })
  );

  const created = await t.mutation(api.chatrooms.createEphemeralChatroom, {
    sessionId: session.sessionId,
    parentChatroomId: mainId,
    idempotencyKey: `key-${label}`,
  });
  const claimed = await t.mutation(api.ephemeralStarts.claimNext, {
    sessionId: session.sessionId,
    hostId,
    hostName: `${hostId}-name`,
    servedMachineId: machineId,
  });
  expect(claimed?.requestId).toBe(created.startRequestId);
  await t.mutation(api.chatrooms.writeEphemeralWorkspaceCopied, {
    sessionId: session.sessionId,
    chatroomId: created.chatroomId,
    workingDir: `/Volumes/proof/${label}`,
  });
  for (const step of EPHEMERAL_START_STEPS.slice(1)) {
    await t.mutation(api.ephemeralStarts.reportStep, {
      sessionId: session.sessionId,
      requestId: created.startRequestId,
      step,
      state: 'succeeded',
    });
  }
  await t.mutation(api.ephemeralStarts.complete, {
    sessionId: session.sessionId,
    requestId: created.startRequestId,
    status: 'ready',
  });
  return { mainId, childId: created.chatroomId };
}

async function seedTask(chatroomId: Id<'chatroom_rooms'>): Promise<Id<'chatroom_tasks'>> {
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_tasks', {
      chatroomId,
      createdBy: 'user',
      content: 'Do the work',
      status: 'pending',
      assignedTo: ROLE,
      createdAt: T0,
      updatedAt: T0,
      queuePosition: 1,
    })
  );
}

describe('messages.getInitPrompt', () => {
  test('a main chatroom prints the id line once and no completion block', async () => {
    const session = await owner('prompt-type-init-main');
    const { mainId } = await seedRooms(session, 'prompt-type-init-main');
    const initPrompt = await t.query(api.messages.getInitPrompt, {
      sessionId: session.sessionId,
      chatroomId: mainId,
      role: ROLE,
      convexUrl: CONVEX_URL,
    });

    for (const prompt of [initPrompt.prompt, initPrompt.rolePrompt]) {
      expect(countOccurrences(prompt, expectedChatroomIdLine(mainId))).toBe(1);
      for (const text of MAIN_FORBIDDEN) expect(prompt).not.toContain(text);
    }
  });

  test('a ready ephemeral chatroom prints the id line once and the completion block', async () => {
    const session = await owner('prompt-type-init-ephemeral');
    const { childId } = await seedRooms(session, 'prompt-type-init-ephemeral');
    const initPrompt = await t.query(api.messages.getInitPrompt, {
      sessionId: session.sessionId,
      chatroomId: childId,
      role: ROLE,
      convexUrl: CONVEX_URL,
    });

    for (const prompt of [initPrompt.prompt, initPrompt.rolePrompt]) {
      expect(countOccurrences(prompt, expectedChatroomIdLine(childId))).toBe(1);
      expect(prompt).toContain(COMPLETION_HEADING);
      expect(prompt).toContain(`chatroom complete --chatroom-id="${childId}" --role="${ROLE}"`);
      expect(prompt).toContain(SHARED_SENTENCE);
      expect(prompt).toContain(CLI_AFTER_EFFECT);
    }
  });
});

describe('messages.getTaskDeliveryPrompt', () => {
  test('both room types print the id line once', async () => {
    const session = await owner('prompt-type-delivery');
    const { mainId, childId } = await seedRooms(session, 'prompt-type-delivery');

    for (const [chatroomId, id] of [
      [mainId, mainId],
      [childId, childId],
    ] as const) {
      const taskId = await seedTask(chatroomId);
      const delivery = await t.query(api.messages.getTaskDeliveryPrompt, {
        sessionId: session.sessionId,
        chatroomId,
        role: ROLE,
        taskId,
        convexUrl: CONVEX_URL,
      });
      expect(countOccurrences(delivery.fullCliOutput, expectedChatroomIdLine(id))).toBe(1);
    }
  });
});

describe('prompts.webapp', () => {
  test('getAgentPrompt prints the id line once for both room types and the completion block only for an ephemeral room', async () => {
    const session = await owner('prompt-type-agent');
    const { mainId, childId } = await seedRooms(session, 'prompt-type-agent');

    const mainPrompt = await t.query(api.prompts.webapp.getAgentPrompt, teamArgs(session, mainId));
    expect(countOccurrences(mainPrompt, expectedChatroomIdLine(mainId))).toBe(1);
    for (const text of MAIN_FORBIDDEN) expect(mainPrompt).not.toContain(text);

    const ephemeralPrompt = await t.query(
      api.prompts.webapp.getAgentPrompt,
      teamArgs(session, childId)
    );
    expect(countOccurrences(ephemeralPrompt, expectedChatroomIdLine(childId))).toBe(1);
    expect(ephemeralPrompt).toContain(COMPLETION_HEADING);
    expect(ephemeralPrompt).toContain(
      `chatroom complete --chatroom-id="${childId}" --role="${ROLE}"`
    );
    expect(ephemeralPrompt).toContain(CLI_AFTER_EFFECT);
  });

  test('getRoleGuidance prints the id line once for both room types', async () => {
    const session = await owner('prompt-type-guidance');
    const { mainId, childId } = await seedRooms(session, 'prompt-type-guidance');

    for (const chatroomId of [mainId, childId]) {
      const guidance = await t.query(
        api.prompts.webapp.getRoleGuidance,
        teamArgs(session, chatroomId)
      );
      expect(countOccurrences(guidance, expectedChatroomIdLine(chatroomId))).toBe(1);
      expect(guidance).not.toContain(COMPLETION_HEADING);
    }
  });

  test('an enabled saved workflow prints the id line once and the writing standard once', async () => {
    const session = await owner('prompt-type-saved-workflow');
    const { mainId, childId } = await seedRooms(session, 'prompt-type-saved-workflow');
    const content = 'Use the saved workflow.';

    for (const chatroomId of [mainId, childId]) {
      await t.mutation(api.chatroomSkillCustomizations.create, {
        sessionId: session.sessionId,
        chatroomId,
        type: DEVELOPMENT_WORKFLOW_CUSTOMIZATION_TYPE,
        name: 'Saved workflow',
        content,
      });
      const prompt = await t.query(
        api.prompts.webapp.getAgentPrompt,
        teamArgs(session, chatroomId)
      );
      const idLine = expectedChatroomIdLine(chatroomId);

      expect(prompt).toBe(`${content}\n\n${WRITING_STANDARD}\n\n${idLine}`);
      expect(countOccurrences(prompt, idLine)).toBe(1);
      expect(countOccurrences(prompt, WRITING_STANDARD)).toBe(1);
    }
  });
});
