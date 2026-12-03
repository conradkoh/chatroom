import type { SessionId } from 'convex-helpers/server/sessions';
import { afterEach, expect, test, vi } from 'vitest';

import { t } from '../test.setup';
import { api } from './_generated/api';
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
