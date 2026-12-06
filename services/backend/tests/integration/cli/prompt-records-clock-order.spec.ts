/**
 * Regression evidence (triage): a captured delivery must win over a receipt for the same task,
 * even when the producer clock reads earlier than the deployment clock.
 *
 * `getRecord` compares `header.deliveredAt` (producer clock, `observedAt`) with
 * `receipt.deliveredAt` (deployment clock, `Date.now()` inside `taskDeliveryReceipts.record`).
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { api } from '../../../convex/_generated/api';
import { t } from '../../../test.setup';

describe('prompt record: producer clock behind the deployment clock', () => {
  test('keeps the captured record when the receipt is stamped later than observedAt', async () => {
    const sessionId = `prompt-record-skew-${Date.now()}` as SessionId;
    const login = await t.mutation(api.auth.loginAnon, { sessionId });
    expect(login.success).toBe(true);
    const chatroomId = await t.mutation(api.chatrooms.create, { sessionId, teamId: 'duo' });
    const handoff = await t.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      content: 'Work to do',
      targetRole: 'builder',
    });
    const messageId = handoff.messageId!;
    const taskId = handoff.newTaskId!;

    // Real order for both producers: receipt first (deployment clock), observation after.
    await t.mutation(api.taskDeliveryReceipts.record, {
      sessionId,
      chatroomId,
      taskId,
      role: 'builder',
      deliveryKind: 'native_inject',
    });
    await t.mutation(api.taskDeliveryReceipts.markStarted, {
      sessionId,
      chatroomId,
      taskId,
      role: 'builder',
    });
    // The producer machine clock is 5 s behind the deployment clock (inside the 5 min tolerance).
    const written = await t.mutation(api.promptRecords.writeDeliveredPrompt, {
      sessionId,
      chatroomId,
      messageId,
      taskId,
      role: 'builder',
      deliveryKind: 'native_inject',
      attemptId: crypto.randomUUID(),
      observedAt: Date.now() - 5_000,
      text: 'the exact delivered prompt',
    });
    expect(written).toEqual({ status: 'stored' });

    const record = await t.query(api.promptRecords.getRecord, { sessionId, chatroomId, messageId });
    // Fails today: kind is 'not_captured' ("Not captured / No prompt text was saved").
    expect(record.kind).toBe('record');
    if (record.kind !== 'record') return;
    expect(record.deliveryPrompt).toMatchObject({
      kind: 'captured',
      text: 'the exact delivered prompt',
    });
  });
});
