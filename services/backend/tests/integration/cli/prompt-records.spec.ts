/**
 * Prompt records — integration tests through public Convex APIs.
 *
 * Every assertion runs against the real Convex functions in-process (`t`): real
 * handoff writes, real composers, real receipt mutations. Nothing in `src/` is
 * mocked; the only non-public writes are fixture rows `t.run` seeds for message
 * shapes no public mutation can produce (progress/notice rows) and the e2e seed
 * mutation's own coverage.
 *
 * Rows without a modern header are adjudicated from `chatroom_taskDeliveryReceipts`
 * alone, so the suite reproduces a real receipt through `taskDeliveryReceipts.record`
 * and `markStarted` instead of inserting receipt rows by hand.
 */

import { createTaskEnvelope } from '@workspace/shared/domain/task-envelope';
import type { SessionId } from 'convex-helpers/server/sessions';
import { convexTest } from 'convex-test';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { api, internal } from '../../../convex/_generated/api';
import type { Doc, Id } from '../../../convex/_generated/dataModel';
import schema from '../../../convex/schema';
import {
  PROMPT_ARTIFACT_MAX_BYTES,
  PROMPT_RECORD_CAPTURE_CUTOFF_MS,
  PROMPT_RECORD_MAX_AVAILABILITY_IDS,
  deliverySnapshotRow,
  promptArtifactBytes,
} from '../../../src/domain/entities/prompt-record';
import { modules, t } from '../../../test.setup';

// ─── Fixtures ───────────────────────────────────────────────────────────────

/** One day before the code cutoff: any row created on this clock is pre-era. */
const PRE_ERA_NOW = PROMPT_RECORD_CAPTURE_CUTOFF_MS - 24 * 60 * 60 * 1000;

function uuid(): string {
  return crypto.randomUUID();
}

let sequence = 0;
function suffix(): string {
  sequence += 1;
  return `${sequence}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

type AnyHarness = typeof t;

async function login(harness: AnyHarness, sessionId: SessionId): Promise<SessionId> {
  const result = await harness.mutation(api.auth.loginAnon, { sessionId });
  expect(result.success).toBe(true);
  return sessionId;
}

async function newOwner(): Promise<SessionId> {
  const sessionId = `prompt-record-owner-${suffix()}` as SessionId;
  return await login(t, sessionId);
}

async function createRoom(
  sessionId: SessionId,
  teamId: 'duo' | 'trio' | 'solo' = 'duo',
  harness: AnyHarness = t
): Promise<Id<'chatroom_rooms'>> {
  return await harness.mutation(api.chatrooms.create, { sessionId, teamId });
}

async function sendUserMessage(
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  content = 'A request'
): Promise<Id<'chatroom_messages'>> {
  return await t.mutation(api.messages.sendMessage, {
    sessionId,
    chatroomId,
    senderRole: 'user',
    content,
    type: 'message',
  });
}

async function sendHandoff(
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  senderRole: string,
  targetRole: string,
  content = 'Work to do',
  harness: AnyHarness = t
): Promise<{ messageId: Id<'chatroom_messages'>; taskId: Id<'chatroom_tasks'> }> {
  const result = await harness.mutation(api.messages.handoff, {
    sessionId,
    chatroomId,
    senderRole,
    content,
    targetRole,
  });
  expect(result.success).toBe(true);
  if (result.messageId === null || result.newTaskId === null) {
    throw new Error(`handoff did not return a message and task: ${JSON.stringify(result.error)}`);
  }
  return { messageId: result.messageId, taskId: result.newTaskId };
}

/** Insert a message shape the public mutations cannot produce. */
async function seedMessage(fields: {
  chatroomId: Id<'chatroom_rooms'>;
  type: Doc<'chatroom_messages'>['type'];
  senderRole?: string;
  targetRole?: string;
  content?: string;
  taskId?: Id<'chatroom_tasks'>;
}): Promise<Id<'chatroom_messages'>> {
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_messages', {
      chatroomId: fields.chatroomId,
      senderRole: fields.senderRole ?? 'builder',
      content: fields.content ?? `seeded ${fields.type}`,
      type: fields.type,
      ...(fields.targetRole !== undefined ? { targetRole: fields.targetRole } : {}),
      ...(fields.taskId !== undefined ? { taskId: fields.taskId } : {}),
    })
  );
}

/** Insert a task row directly (used only to shape legacy evidence). */
async function seedTask(fields: {
  chatroomId: Id<'chatroom_rooms'>;
  assignedTo?: string;
  sourceMessageId?: Id<'chatroom_messages'>;
  status?: Doc<'chatroom_tasks'>['status'];
  startedAt?: number;
}): Promise<Id<'chatroom_tasks'>> {
  const now = Date.now();
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_tasks', {
      chatroomId: fields.chatroomId,
      createdBy: 'user',
      content: 'seeded task',
      status: fields.status ?? 'pending',
      queuePosition: 1000 + sequence,
      createdAt: now,
      updatedAt: now,
      ...(fields.assignedTo !== undefined ? { assignedTo: fields.assignedTo } : {}),
      ...(fields.sourceMessageId !== undefined ? { sourceMessageId: fields.sourceMessageId } : {}),
      ...(fields.startedAt !== undefined ? { startedAt: fields.startedAt } : {}),
    })
  );
}

async function writeSystem(
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  role: string,
  systemKey: string,
  body:
    | { kind: 'dedicated_system' | 'combined_init' | 'inline_system'; text: string }
    | { kind: 'none' },
  observedAt = Date.now(),
  harness?: 'claude-sdk',
  testHarness: AnyHarness = t
) {
  return await testHarness.mutation(api.promptRecords.writeSystemPrompt, {
    sessionId,
    chatroomId,
    role,
    systemKey,
    observedAt,
    ...(harness !== undefined ? { harness } : {}),
    body,
  });
}

async function writeDelivery(
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  input: {
    messageId: Id<'chatroom_messages'>;
    taskId: Id<'chatroom_tasks'>;
    role: string;
    attemptId?: string;
    observedAt?: number;
    systemKey?: string;
    text?: string;
    deliveryKind?: 'native_inject' | 'cli_get_next_task';
    harness?: 'claude-sdk';
  },
  harness: AnyHarness = t
) {
  return await harness.mutation(api.promptRecords.writeDeliveredPrompt, {
    sessionId,
    chatroomId,
    messageId: input.messageId,
    taskId: input.taskId,
    role: input.role,
    deliveryKind: input.deliveryKind ?? 'cli_get_next_task',
    attemptId: input.attemptId ?? uuid(),
    observedAt: input.observedAt ?? Date.now(),
    ...(input.systemKey !== undefined ? { systemKey: input.systemKey } : {}),
    ...(input.text !== undefined ? { text: input.text } : {}),
    ...(input.harness !== undefined ? { harness: input.harness } : {}),
  });
}

async function readRecord(
  sessionId: SessionId,
  chatroomId: Id<'chatroom_rooms'>,
  messageId: Id<'chatroom_messages'>,
  harness: AnyHarness = t
) {
  return await harness.query(api.promptRecords.getRecord, { sessionId, chatroomId, messageId });
}

/** Turn the process clock back before the era cutoff. Call `vi.useRealTimers()` to return. */
function startPreEraClock(): void {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(PRE_ERA_NOW);
}

/**
 * A deployment opened on the pre-era clock: `convex-test` derives `_creationTime` from
 * `Date.now()` and never goes backwards, so a message recorded before the era cutoff needs
 * its own harness, opened while the clock is still back.
 */
async function preEraRoom(): Promise<{
  harness: AnyHarness;
  sessionId: SessionId;
  chatroomId: Id<'chatroom_rooms'>;
}> {
  const harness = convexTest({ schema, modules });
  const sessionId = `prompt-record-pre-era-${suffix()}` as SessionId;
  await login(harness, sessionId);
  const chatroomId = await createRoom(sessionId, 'duo', harness);
  return { harness, sessionId, chatroomId };
}

/**
 * Drop the governing-template artifact the handoff write captured. A row recorded before
 * the feature existed had no artifact at all, and no public command can form that shape
 * any more, so the legacy fixture needs this one deletion.
 */
async function deleteTemplateSnapshots(
  harness: AnyHarness,
  chatroomId: Id<'chatroom_rooms'>,
  role: string,
  messageId: Id<'chatroom_messages'>
): Promise<void> {
  await harness.run(async (ctx) => {
    const rows = await ctx.db
      .query('chatroom_promptSnapshots')
      .withIndex('by_chatroom_kind_role_key', (q) =>
        q.eq('chatroomId', chatroomId).eq('kind', 'template').eq('role', role).eq('key', messageId)
      )
      .collect();
    for (const row of rows) await ctx.db.delete('chatroom_promptSnapshots', row._id);
  });
}

afterEach(() => {
  vi.useRealTimers();
});

// ─── 1. New flow end to end ─────────────────────────────────────────────────

describe('new flow', () => {
  test('captures the real init, delivery and governing template text', async () => {
    const sessionId = await newOwner();
    const chatroomId = await createRoom(sessionId);
    await sendUserMessage(sessionId, chatroomId);
    const { messageId, taskId } = await sendHandoff(sessionId, chatroomId, 'planner', 'builder');

    const init = await t.query(api.messages.getInitPrompt, {
      sessionId,
      chatroomId,
      role: 'builder',
    });
    const delivery = await t.query(api.messages.getTaskDeliveryPrompt, {
      sessionId,
      chatroomId,
      role: 'builder',
      taskId,
      messageId,
    });

    const systemKey = uuid();
    expect(
      await writeSystem(sessionId, chatroomId, 'builder', systemKey, {
        kind: 'combined_init',
        text: init.prompt,
      })
    ).toEqual({ status: 'stored' });
    expect(
      await writeDelivery(sessionId, chatroomId, {
        messageId,
        taskId,
        role: 'builder',
        systemKey,
        text: delivery.fullCliOutput,
      })
    ).toEqual({ status: 'stored' });

    const record = await readRecord(sessionId, chatroomId, messageId);
    expect(record.kind).toBe('record');
    if (record.kind !== 'record') return;

    expect(record.systemPrompt).toMatchObject({
      kind: 'captured',
      format: 'combined_init',
      harness: null,
    });
    if (record.systemPrompt.kind !== 'captured') throw new Error('system not captured');
    expect(record.systemPrompt.text).toBe(init.prompt);

    expect(record.deliveryPrompt.kind).toBe('captured');
    if (record.deliveryPrompt.kind !== 'captured') throw new Error('delivery not captured');
    expect(record.deliveryPrompt.text).toBe(delivery.fullCliOutput);

    expect(record.handoffTemplate).toMatchObject({
      kind: 'captured',
      fromRole: 'planner',
      targetRole: 'builder',
      mode: 'code',
    });
    if (record.handoffTemplate.kind !== 'captured') throw new Error('template not captured');
    expect(record.handoffTemplate.text).toContain('Handoff template `planner` → `builder`');
    expect(record.handoffTemplate.text).toContain('**Detail bar:**');

    expect(record.delivery).toMatchObject({
      role: 'builder',
      kind: 'cli_get_next_task',
    });
  });
});

// ─── 2. The additive hint ───────────────────────────────────────────────────

describe('getTaskDeliveryPrompt hint', () => {
  test('exposes the resolved source of an eligible handoff', async () => {
    const sessionId = await newOwner();
    const chatroomId = await createRoom(sessionId);
    const { messageId, taskId } = await sendHandoff(sessionId, chatroomId, 'planner', 'builder');

    const result = await t.query(api.messages.getTaskDeliveryPrompt, {
      sessionId,
      chatroomId,
      role: 'builder',
      taskId,
      messageId,
    });
    expect(result.promptRecord).toEqual({ messageId, includeText: true });
  });

  test('offers text only for a message created at or after the era cutoff', async () => {
    startPreEraClock();
    const { harness, sessionId, chatroomId } = await preEraRoom();
    const before = await sendHandoff(
      sessionId,
      chatroomId,
      'planner',
      'builder',
      'Work to do',
      harness
    );

    const preEra = await harness.query(api.messages.getTaskDeliveryPrompt, {
      sessionId,
      chatroomId,
      role: 'builder',
      taskId: before.taskId,
      messageId: before.messageId,
    });
    expect(preEra.promptRecord).toEqual({ messageId: before.messageId, includeText: false });

    // Back on today's clock, in a room of the same deployment: only the message's era decides.
    vi.useRealTimers();
    const laterRoom = await createRoom(sessionId, 'duo', harness);
    const after = await sendHandoff(
      sessionId,
      laterRoom,
      'planner',
      'builder',
      'Work to do',
      harness
    );

    const postEra = await harness.query(api.messages.getTaskDeliveryPrompt, {
      sessionId,
      chatroomId: laterRoom,
      role: 'builder',
      taskId: after.taskId,
      messageId: after.messageId,
    });
    expect(postEra.promptRecord).toEqual({ messageId: after.messageId, includeText: true });

    // The pre-era row is unchanged by the clock having moved past the cutoff (prd R6).
    const stillPreEra = await harness.query(api.messages.getTaskDeliveryPrompt, {
      sessionId,
      chatroomId,
      role: 'builder',
      taskId: before.taskId,
      messageId: before.messageId,
    });
    expect(stillPreEra.promptRecord).toEqual({ messageId: before.messageId, includeText: false });
  });

  test('omits the hint when the resolved source is a queue row', async () => {
    const sessionId = await newOwner();
    const chatroomId = await createRoom(sessionId);
    const { taskId } = await sendHandoff(sessionId, chatroomId, 'planner', 'builder');
    const queueId = await t.run((ctx) =>
      ctx.db.insert('chatroom_messageQueue', {
        chatroomId,
        senderRole: 'user',
        content: 'queued',
        type: 'message',
        queuePosition: 1,
      })
    );

    const result = await t.query(api.messages.getTaskDeliveryPrompt, {
      sessionId,
      chatroomId,
      role: 'builder',
      taskId,
      messageId: queueId,
    });
    expect(result.promptRecord).toBeUndefined();
  });
});

// ─── 3. System prompt formats ───────────────────────────────────────────────

describe('system prompt artifact', () => {
  test('reports a dedicated prompt format, harness and an explicit absence', async () => {
    const sessionId = await newOwner();
    const chatroomId = await createRoom(sessionId);
    const { messageId, taskId } = await sendHandoff(sessionId, chatroomId, 'planner', 'builder');

    const dedicatedKey = uuid();
    await writeSystem(
      sessionId,
      chatroomId,
      'builder',
      dedicatedKey,
      { kind: 'dedicated_system', text: 'dedicated instructions' },
      Date.now(),
      'claude-sdk'
    );
    await writeDelivery(sessionId, chatroomId, {
      messageId,
      taskId,
      role: 'builder',
      systemKey: dedicatedKey,
    });

    const record = await readRecord(sessionId, chatroomId, messageId);
    if (record.kind !== 'record') throw new Error(`expected record, got ${record.kind}`);
    expect(record.systemPrompt).toMatchObject({
      kind: 'captured',
      format: 'dedicated_system',
      harness: 'claude-sdk',
      text: 'dedicated instructions',
    });

    const absentKey = uuid();
    await writeSystem(sessionId, chatroomId, 'builder', absentKey, { kind: 'none' });
    await writeDelivery(sessionId, chatroomId, {
      messageId,
      taskId,
      role: 'builder',
      systemKey: absentKey,
    });

    const next = await readRecord(sessionId, chatroomId, messageId);
    if (next.kind !== 'record') throw new Error(`expected record, got ${next.kind}`);
    expect(next.systemPrompt.kind).toBe('no_system_prompt');
    if (next.systemPrompt.kind !== 'no_system_prompt') return;
    expect(Number.isFinite(next.systemPrompt.capturedAt)).toBe(true);
  });
});

// ─── 4. not_found ───────────────────────────────────────────────────────────

describe('not_found', () => {
  test('returns not_found for an unknown id and a foreign room message', async () => {
    const sessionId = await newOwner();
    const chatroomId = await createRoom(sessionId);
    const otherRoom = await createRoom(sessionId);
    const otherMessage = await seedMessage({ chatroomId: otherRoom, type: 'handoff' });

    const deleted = await t.run(async (ctx) => {
      const id = await ctx.db.insert('chatroom_messages', {
        chatroomId,
        senderRole: 'builder',
        content: 'gone',
        type: 'progress',
      });
      await ctx.db.delete('chatroom_messages', id);
      return id;
    });

    expect(await readRecord(sessionId, chatroomId, deleted)).toEqual({ kind: 'not_found' });
    expect(await readRecord(sessionId, chatroomId, otherMessage)).toEqual({ kind: 'not_found' });
  });
});

// ─── 5. not_delivered ───────────────────────────────────────────────────────

describe('not_delivered', () => {
  test('excludes every row shape that never reaches an agent', async () => {
    const sessionId = await newOwner();
    const chatroomId = await createRoom(sessionId);

    const progress = await seedMessage({ chatroomId, type: 'progress' });
    const notice = await seedMessage({ chatroomId, type: 'notice', senderRole: 'builder' });
    const toUser = await seedMessage({
      chatroomId,
      type: 'handoff',
      senderRole: 'builder',
      targetRole: 'user',
    });
    const userWithoutTask = await seedMessage({
      chatroomId,
      type: 'message',
      senderRole: 'user',
    });
    const undeliveredHandoff = await seedMessage({
      chatroomId,
      type: 'handoff',
      senderRole: 'planner',
      targetRole: 'builder',
    });

    for (const messageId of [progress, notice, toUser, userWithoutTask, undeliveredHandoff]) {
      const record = await readRecord(sessionId, chatroomId, messageId);
      expect(record.kind).toBe('not_delivered');
    }
  });
});

// ─── 6. not_captured with provenance ────────────────────────────────────────

describe('not_captured', () => {
  test('reports the single nothing-captured state for a handoff recorded before the era', async () => {
    startPreEraClock();
    const { harness, sessionId, chatroomId } = await preEraRoom();
    const { messageId, taskId } = await sendHandoff(
      sessionId,
      chatroomId,
      'planner',
      'builder',
      'Work to do',
      harness
    );
    // A row recorded before the feature existed carried no artifact at all; the handoff write
    // now always captures its template, so the legacy shape needs that one deletion.
    await deleteTemplateSnapshots(harness, chatroomId, 'builder', messageId);
    vi.useRealTimers();

    expect(
      await writeDelivery(
        sessionId,
        chatroomId,
        { messageId, taskId, role: 'builder', text: 'not captured' },
        harness
      )
    ).toEqual({ status: 'stored' });

    const record = await readRecord(sessionId, chatroomId, messageId, harness);
    expect(record.kind).toBe('not_captured');
    if (record.kind !== 'not_captured') return;
    expect(record.delivery).toMatchObject({
      role: 'builder',
      kind: 'cli_get_next_task',
      harness: null,
    });
    expect(record.delivery.deliveredAt).toBeGreaterThan(0);
  });

  test('reports not_captured for a delivery-only modern row on a user message', async () => {
    const sessionId = await newOwner();
    const chatroomId = await createRoom(sessionId);
    const messageId = await sendUserMessage(sessionId, chatroomId);
    const { taskId, role } = await t.run(async (ctx) => {
      const message = await ctx.db.get('chatroom_messages', messageId);
      if (!message?.taskId) throw new Error('user message task missing');
      const task = await ctx.db.get('chatroom_tasks', message.taskId);
      return { taskId: message.taskId, role: task?.assignedTo ?? 'builder' };
    });

    await writeDelivery(sessionId, chatroomId, {
      messageId,
      taskId,
      role,
    });

    const record = await readRecord(sessionId, chatroomId, messageId);
    expect(record.kind).toBe('not_captured');
    if (record.kind !== 'not_captured') return;
    expect(record.delivery.role).toBe(role);
  });
});

// ─── 7. Immutable capture ───────────────────────────────────────────────────

describe('immutable capture', () => {
  test('a repeated attempt returns the existing row; a new attempt becomes the latest', async () => {
    const sessionId = await newOwner();
    const chatroomId = await createRoom(sessionId);
    const { messageId, taskId } = await sendHandoff(sessionId, chatroomId, 'planner', 'builder');
    const attemptId = uuid();

    expect(
      await writeDelivery(sessionId, chatroomId, {
        messageId,
        taskId,
        role: 'builder',
        attemptId,
        text: 'first',
      })
    ).toEqual({ status: 'stored' });
    expect(
      await writeDelivery(sessionId, chatroomId, {
        messageId,
        taskId,
        role: 'builder',
        attemptId,
        text: 'second',
      })
    ).toEqual({ status: 'duplicate' });

    const first = await readRecord(sessionId, chatroomId, messageId);
    if (first.kind !== 'record') throw new Error(`expected record, got ${first.kind}`);
    expect(first.deliveryPrompt).toMatchObject({ kind: 'captured', text: 'first' });

    const latestAt = Date.now() + 1000;
    expect(
      await writeDelivery(sessionId, chatroomId, {
        messageId,
        taskId,
        role: 'builder',
        observedAt: latestAt,
        text: 'third',
      })
    ).toEqual({ status: 'stored' });

    const second = await readRecord(sessionId, chatroomId, messageId);
    if (second.kind !== 'record') throw new Error(`expected record, got ${second.kind}`);
    expect(second.deliveryPrompt).toMatchObject({ kind: 'captured', text: 'third' });
    expect(second.delivery.deliveredAt).toBe(latestAt);
  });
});

// ─── 8. Out-of-order and delayed writes ─────────────────────────────────────

describe('out-of-order writes', () => {
  test('resolves a system artifact written after its delivery', async () => {
    const sessionId = await newOwner();
    const chatroomId = await createRoom(sessionId);
    const { messageId, taskId } = await sendHandoff(sessionId, chatroomId, 'planner', 'builder');
    const systemKey = uuid();
    const systemObservedAt = Date.now() - 5000;

    await writeDelivery(sessionId, chatroomId, {
      messageId,
      taskId,
      role: 'builder',
      systemKey,
      text: 'delivery',
    });

    const before = await readRecord(sessionId, chatroomId, messageId);
    if (before.kind !== 'record') throw new Error(`expected record, got ${before.kind}`);
    expect(before.systemPrompt).toEqual({ kind: 'not_captured' });

    await writeSystem(
      sessionId,
      chatroomId,
      'builder',
      systemKey,
      { kind: 'inline_system', text: 'late system' },
      systemObservedAt
    );

    const after = await readRecord(sessionId, chatroomId, messageId);
    if (after.kind !== 'record') throw new Error(`expected record, got ${after.kind}`);
    expect(after.systemPrompt).toMatchObject({
      kind: 'captured',
      format: 'inline_system',
      text: 'late system',
      capturedAt: systemObservedAt,
    });
  });

  test('keeps the latest observed attempt even when it was written first', async () => {
    const sessionId = await newOwner();
    const chatroomId = await createRoom(sessionId);
    const { messageId, taskId } = await sendHandoff(sessionId, chatroomId, 'planner', 'builder');

    const laterAt = Date.now();
    await writeDelivery(sessionId, chatroomId, {
      messageId,
      taskId,
      role: 'builder',
      observedAt: laterAt,
      text: 'later attempt',
    });
    await writeDelivery(sessionId, chatroomId, {
      messageId,
      taskId,
      role: 'builder',
      observedAt: laterAt - 2000,
      text: 'earlier attempt',
    });

    const record = await readRecord(sessionId, chatroomId, messageId);
    if (record.kind !== 'record') throw new Error(`expected record, got ${record.kind}`);
    expect(record.delivery.deliveredAt).toBe(laterAt);
    expect(record.deliveryPrompt).toMatchObject({ kind: 'captured', text: 'later attempt' });
  });
});

// ─── 9. Mode render ─────────────────────────────────────────────────────────

describe('governing template mode', () => {
  async function captureWithSourceMode(mode: 'chat' | 'code') {
    const sessionId = await newOwner();
    const chatroomId = await createRoom(sessionId, 'trio');
    const sourceMessage = await seedMessage({
      chatroomId,
      type: 'message',
      senderRole: 'user',
    });
    await seedTask({
      chatroomId,
      assignedTo: 'specifier',
      sourceMessageId: sourceMessage,
      status: 'in_progress',
    });
    await t.run((ctx) =>
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', chatroomId).eq('status', 'in_progress')
        )
        .collect()
        .then(async (tasks) => {
          for (const task of tasks) {
            if (task.assignedTo !== 'specifier') continue;
            await ctx.db.patch('chatroom_tasks', task._id, {
              taskEnvelope: createTaskEnvelope({ conversationMode: mode }),
            });
          }
        })
    );

    const { messageId, taskId } = await sendHandoff(
      sessionId,
      chatroomId,
      'specifier',
      'coordinator',
      'Report back'
    );
    await writeDelivery(sessionId, chatroomId, {
      messageId,
      taskId,
      role: 'coordinator',
      text: 'delivery',
    });
    const record = await readRecord(sessionId, chatroomId, messageId);
    if (record.kind !== 'record') throw new Error(`expected record, got ${record.kind}`);
    if (record.handoffTemplate.kind !== 'captured') {
      throw new Error(`expected captured template, got ${record.handoffTemplate.kind}`);
    }
    return record.handoffTemplate;
  }

  test('renders the chat bucket for a chat-mode source task', async () => {
    const template = await captureWithSourceMode('chat');
    expect(template.mode).toBe('chat');
    expect(template.text).toContain('chat response for the coordinator');
  });

  test('renders the code bucket for a code-mode source task', async () => {
    const template = await captureWithSourceMode('code');
    expect(template.mode).toBe('code');
    expect(template.text).toContain('## Summary');
    expect(template.text).not.toContain('chat response for the coordinator');
  });
});

// ─── 10. Static vs contextual pair render ───────────────────────────────────

describe('template availability', () => {
  test('captures a builtin preset pair and records an explicit no-template pair', async () => {
    const sessionId = await newOwner();
    const chatroomId = await createRoom(sessionId);
    const { messageId, taskId } = await sendHandoff(sessionId, chatroomId, 'planner', 'builder');
    await writeDelivery(sessionId, chatroomId, {
      messageId,
      taskId,
      role: 'builder',
      text: 'delivery',
    });

    const builtin = await readRecord(sessionId, chatroomId, messageId);
    if (builtin.kind !== 'record') throw new Error(`expected record, got ${builtin.kind}`);
    expect(builtin.handoffTemplate.kind).toBe('captured');

    // A room on a custom team cannot be created with roles, so exercise the production
    // writer directly for the unknown-team pair (it stores `null` as an explicit absence).
    const customRoom = await createRoom(sessionId);
    const custom = await sendHandoff(sessionId, customRoom, 'planner', 'builder');
    // The handoff write captures the builtin pair now; drop it so this test exercises a
    // message whose template was never captured.
    await deleteTemplateSnapshots(t, customRoom, 'builder', custom.messageId);
    await t.mutation(internal.promptRecords.writeGoverningTemplate, {
      chatroomId: customRoom,
      messageId: custom.messageId,
      fromRole: 'planner',
      targetRole: 'builder',
      teamId: 'custom-team',
      mode: 'code',
      nativeIntegration: false,
      cli: 'chatroom',
      commandSurface: 'main',
    });
    await writeDelivery(sessionId, customRoom, {
      messageId: custom.messageId,
      taskId: custom.taskId,
      role: 'builder',
      text: 'delivery',
    });

    const noTemplate = await readRecord(sessionId, customRoom, custom.messageId);
    if (noTemplate.kind !== 'record') {
      throw new Error(`expected record, got ${noTemplate.kind}`);
    }
    expect(noTemplate.handoffTemplate).toMatchObject({
      kind: 'no_template',
      fromRole: 'planner',
      targetRole: 'builder',
      mode: 'code',
      teamId: 'custom-team',
    });
    expect('text' in noTemplate.handoffTemplate).toBe(false);
  });
});

// ─── 11. User row template ─────────────────────────────────────────────────

describe('user rows', () => {
  test('reports not_applicable for a user message with a modern header', async () => {
    const sessionId = await newOwner();
    const chatroomId = await createRoom(sessionId);
    const messageId = await sendUserMessage(sessionId, chatroomId);
    const { taskId, role } = await t.run(async (ctx) => {
      const message = await ctx.db.get('chatroom_messages', messageId);
      if (!message?.taskId) throw new Error('user message task missing');
      const task = await ctx.db.get('chatroom_tasks', message.taskId);
      return { taskId: message.taskId, role: task?.assignedTo ?? 'builder' };
    });

    await writeDelivery(sessionId, chatroomId, {
      messageId,
      taskId,
      role,
      text: 'delivery',
    });

    const record = await readRecord(sessionId, chatroomId, messageId);
    if (record.kind !== 'record') throw new Error(`expected record, got ${record.kind}`);
    expect(record.handoffTemplate).toEqual({ kind: 'not_applicable' });
  });
});

// ─── 12. Cross-room access refusal ─────────────────────────────────────────

describe('access control', () => {
  test('refuses a foreign session and reports a foreign message as not_found', async () => {
    const owner = await newOwner();
    const chatroomId = await createRoom(owner);
    const otherOwner = await newOwner();
    const otherRoom = await createRoom(otherOwner);
    const otherMessage = await sendUserMessage(otherOwner, otherRoom);

    await expect(
      t.query(api.promptRecords.getRecord, {
        sessionId: otherOwner,
        chatroomId,
        messageId: otherMessage,
      })
    ).rejects.toMatchObject({ data: { code: 'ACCESS_DENIED' } });

    await expect(
      t.query(api.promptRecords.listDeliveredMessageIds, {
        sessionId: otherOwner,
        chatroomId,
        messageIds: [otherMessage],
      })
    ).rejects.toMatchObject({ data: { code: 'ACCESS_DENIED' } });

    expect(await readRecord(owner, chatroomId, otherMessage)).toEqual({ kind: 'not_found' });
  });
});

// ─── 13. Availability ──────────────────────────────────────────────────────

describe('listDeliveredMessageIds', () => {
  async function seededIds(chatroomId: Id<'chatroom_rooms'>, count: number) {
    const ids: Id<'chatroom_messages'>[] = [];
    for (let i = 0; i < count; i += 1) {
      ids.push(await seedMessage({ chatroomId, type: 'progress' }));
    }
    return ids;
  }

  test('rejects more than the maximum unique ids and accepts a duplicated batch', async () => {
    const sessionId = await newOwner();
    const chatroomId = await createRoom(sessionId);
    const ids = await seededIds(chatroomId, PROMPT_RECORD_MAX_AVAILABILITY_IDS + 1);

    await expect(
      t.query(api.promptRecords.listDeliveredMessageIds, {
        sessionId,
        chatroomId,
        messageIds: ids,
      })
    ).rejects.toMatchObject({ data: { code: 'INVALID_INPUT' } });

    const accepted = await t.query(api.promptRecords.listDeliveredMessageIds, {
      sessionId,
      chatroomId,
      messageIds: [...ids.slice(0, PROMPT_RECORD_MAX_AVAILABILITY_IDS), ids[0]],
    });
    expect(Object.keys(accepted)).toEqual(['messageIds']);
  });

  test('returns only confirmed ids and never text', async () => {
    const sessionId = await newOwner();
    const chatroomId = await createRoom(sessionId);

    const confirmed = await sendHandoff(sessionId, chatroomId, 'planner', 'builder');
    await writeDelivery(sessionId, chatroomId, {
      messageId: confirmed.messageId,
      taskId: confirmed.taskId,
      role: 'builder',
      text: 'delivery',
    });

    const legacyPlan = await seedMessage({
      chatroomId,
      type: 'plan',
      senderRole: 'planner',
      targetRole: 'builder',
    });
    const legacyTask = await seedTask({
      chatroomId,
      assignedTo: 'builder',
      sourceMessageId: legacyPlan,
      status: 'in_progress',
    });
    await t.run((ctx) => ctx.db.patch('chatroom_messages', legacyPlan, { taskId: legacyTask }));
    await t.mutation(api.taskDeliveryReceipts.record, {
      sessionId,
      chatroomId,
      taskId: legacyTask,
      role: 'builder',
      deliveryKind: 'native_inject',
    });
    await t.mutation(api.taskDeliveryReceipts.markStarted, {
      sessionId,
      chatroomId,
      taskId: legacyTask,
      role: 'builder',
    });

    const excluded = await seedMessage({ chatroomId, type: 'progress' });
    const notice = await seedMessage({ chatroomId, type: 'notice' });
    const document = await seedMessage({ chatroomId, type: 'document' });
    const newContext = await seedMessage({ chatroomId, type: 'new-context' });
    const toUser = await seedMessage({
      chatroomId,
      type: 'handoff',
      senderRole: 'builder',
      targetRole: 'user',
    });
    const undelivered = await seedMessage({
      chatroomId,
      type: 'handoff',
      senderRole: 'planner',
      targetRole: 'builder',
    });

    const result = await t.query(api.promptRecords.listDeliveredMessageIds, {
      sessionId,
      chatroomId,
      messageIds: [
        confirmed.messageId,
        legacyPlan,
        excluded,
        notice,
        document,
        newContext,
        toUser,
        undelivered,
      ],
    });
    expect(Object.keys(result)).toEqual(['messageIds']);
    expect(new Set(result.messageIds)).toEqual(new Set([confirmed.messageId, legacyPlan]));
  });

  test('does not confirm a purged task whose receipt never started', async () => {
    const sessionId = await newOwner();
    const chatroomId = await createRoom(sessionId);
    const message = await seedMessage({
      chatroomId,
      type: 'handoff',
      senderRole: 'planner',
      targetRole: 'builder',
    });
    const taskId = await seedTask({
      chatroomId,
      assignedTo: 'builder',
      sourceMessageId: message,
      status: 'in_progress',
    });
    await t.run((ctx) => ctx.db.patch('chatroom_messages', message, { taskId }));
    await t.mutation(api.taskDeliveryReceipts.record, {
      sessionId,
      chatroomId,
      taskId,
      role: 'builder',
      deliveryKind: 'cli_get_next_task',
    });
    await t.run((ctx) => ctx.db.delete('chatroom_tasks', taskId));

    const result = await t.query(api.promptRecords.listDeliveredMessageIds, {
      sessionId,
      chatroomId,
      messageIds: [message],
    });
    expect(result.messageIds).toEqual([]);

    const record = await readRecord(sessionId, chatroomId, message);
    expect(record.kind).toBe('not_delivered');
  });
});

// ─── 14. Legacy delivered-not-captured ─────────────────────────────────────

describe('legacy receipt evidence', () => {
  test('reads provenance from a started receipt with no modern header', async () => {
    const sessionId = await newOwner();
    const chatroomId = await createRoom(sessionId);
    const { messageId, taskId } = await sendHandoff(sessionId, chatroomId, 'planner', 'builder');
    await writeDelivery(sessionId, chatroomId, {
      messageId,
      taskId,
      role: 'builder',
      text: 'modern text',
    });
    // Drop the modern header so only the receipt remains.
    await t.run(async (ctx) => {
      const headers = await ctx.db
        .query('chatroom_promptDeliveries')
        .withIndex('by_chatroom_message_deliveredAt', (q) =>
          q.eq('chatroomId', chatroomId).eq('messageId', messageId)
        )
        .collect();
      for (const header of headers) await ctx.db.delete('chatroom_promptDeliveries', header._id);
    });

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

    const record = await readRecord(sessionId, chatroomId, messageId);
    expect(record.kind).toBe('not_captured');
    if (record.kind !== 'not_captured') return;
    expect(record.delivery).toMatchObject({
      role: 'builder',
      kind: 'native_inject',
      harness: null,
    });
    expect('systemPrompt' in record).toBe(false);
    expect('deliveryPrompt' in record).toBe(false);
    expect('handoffTemplate' in record).toBe(false);
  });

  test('does not confirm a preflight-only receipt', async () => {
    const sessionId = await newOwner();
    const chatroomId = await createRoom(sessionId);
    const { messageId, taskId } = await sendHandoff(sessionId, chatroomId, 'planner', 'builder');
    await t.mutation(api.taskDeliveryReceipts.record, {
      sessionId,
      chatroomId,
      taskId,
      role: 'builder',
      deliveryKind: 'cli_get_next_task',
    });

    const record = await readRecord(sessionId, chatroomId, messageId);
    expect(record.kind).toBe('not_delivered');
  });
});

// ─── 15. Task-cleanup survival ─────────────────────────────────────────────

describe('task cleanup', () => {
  test('keeps a captured record readable after the task row is deleted', async () => {
    const sessionId = await newOwner();
    const chatroomId = await createRoom(sessionId);
    const { messageId, taskId } = await sendHandoff(sessionId, chatroomId, 'planner', 'builder');
    const systemKey = uuid();
    await writeSystem(sessionId, chatroomId, 'builder', systemKey, {
      kind: 'combined_init',
      text: 'system text',
    });
    await writeDelivery(sessionId, chatroomId, {
      messageId,
      taskId,
      role: 'builder',
      systemKey,
      text: 'delivery text',
    });

    const before = await readRecord(sessionId, chatroomId, messageId);
    await t.run((ctx) => ctx.db.delete('chatroom_tasks', taskId));
    const after = await readRecord(sessionId, chatroomId, messageId);

    expect(after).toEqual(before);
    expect(after.kind).toBe('record');
  });
});

// ─── 16. Partial / era / oversize ────────────────────────────────────────────

describe('partial capture', () => {
  test('stores the header but discards supplied text for a message created before the era cutoff', async () => {
    startPreEraClock();
    const { harness, sessionId, chatroomId } = await preEraRoom();
    const { messageId, taskId } = await sendHandoff(
      sessionId,
      chatroomId,
      'planner',
      'builder',
      'Work to do',
      harness
    );
    vi.useRealTimers();

    expect(
      await writeDelivery(
        sessionId,
        chatroomId,
        { messageId, taskId, role: 'builder', text: 'delivery text' },
        harness
      )
    ).toEqual({ status: 'stored' });

    const header = await harness.run((ctx) =>
      ctx.db
        .query('chatroom_promptDeliveries')
        .withIndex('by_chatroom_message_deliveredAt', (q) =>
          q.eq('chatroomId', chatroomId).eq('messageId', messageId)
        )
        .first()
    );
    expect(header).not.toBeNull();
    expect(header?.deliverySnapshotId).toBeUndefined();

    const record = await readRecord(sessionId, chatroomId, messageId, harness);
    if (record.kind !== 'record') throw new Error(`expected record, got ${record.kind}`);
    expect(record.deliveryPrompt).toEqual({ kind: 'not_captured' });
    expect(record.systemPrompt).toEqual({ kind: 'not_captured' });
    // The governing template is not era-gated: it is a write-time render, not a delivery text.
    expect(record.handoffTemplate.kind).toBe('captured');
  });

  function payloadAtSize(
    chatroomId: Id<'chatroom_rooms'>,
    attemptId: string,
    capturedAt: number,
    size: number
  ) {
    const empty = deliverySnapshotRow({
      chatroomId,
      role: 'builder',
      key: attemptId,
      capturedAt,
      text: '',
    });
    const base = promptArtifactBytes(empty);
    return deliverySnapshotRow({
      chatroomId,
      role: 'builder',
      key: attemptId,
      capturedAt,
      text: 'a'.repeat(size - base),
    });
  }

  test('stores a payload exactly at the ceiling and omits one byte over whole', async () => {
    const sessionId = await newOwner();
    const chatroomId = await createRoom(sessionId);
    const { messageId, taskId } = await sendHandoff(sessionId, chatroomId, 'planner', 'builder');
    const systemKey = uuid();
    await writeSystem(sessionId, chatroomId, 'builder', systemKey, {
      kind: 'combined_init',
      text: 'system text',
    });

    const atCeiling = payloadAtSize(chatroomId, uuid(), Date.now(), PROMPT_ARTIFACT_MAX_BYTES);
    expect(promptArtifactBytes(atCeiling)).toBe(PROMPT_ARTIFACT_MAX_BYTES);
    if (atCeiling.body.kind !== 'text') throw new Error('expected a text body');
    const ceilingText = atCeiling.body.text;

    expect(
      await writeDelivery(sessionId, chatroomId, {
        messageId,
        taskId,
        role: 'builder',
        systemKey,
        text: ceilingText,
      })
    ).toEqual({ status: 'stored' });
    const stored = await readRecord(sessionId, chatroomId, messageId);
    if (stored.kind !== 'record') throw new Error(`expected record, got ${stored.kind}`);
    expect(stored.deliveryPrompt).toMatchObject({ kind: 'captured', text: ceilingText });

    const overCeiling = payloadAtSize(
      chatroomId,
      uuid(),
      Date.now(),
      PROMPT_ARTIFACT_MAX_BYTES + 1
    );
    if (overCeiling.body.kind !== 'text') throw new Error('expected a text body');
    expect(
      await writeDelivery(sessionId, chatroomId, {
        messageId,
        taskId,
        role: 'builder',
        systemKey,
        text: overCeiling.body.text,
      })
    ).toEqual({ status: 'stored' });

    const skipped = await readRecord(sessionId, chatroomId, messageId);
    if (skipped.kind !== 'record') throw new Error(`expected record, got ${skipped.kind}`);
    expect(skipped.deliveryPrompt).toEqual({ kind: 'not_captured' });
    expect(skipped.systemPrompt.kind).toBe('captured');
    expect(skipped.handoffTemplate.kind).toBe('captured');
  });
});

// ─── 17. The era rule and immutable capture ──────────────────────────────────

describe('capture era', () => {
  test('a pre-era message never gains text from a later redelivery', async () => {
    startPreEraClock();
    const { harness, sessionId, chatroomId } = await preEraRoom();
    const { messageId, taskId } = await sendHandoff(
      sessionId,
      chatroomId,
      'planner',
      'builder',
      'Work to do',
      harness
    );
    vi.useRealTimers();

    // First observation records metadata only …
    expect(
      await writeDelivery(sessionId, chatroomId, { messageId, taskId, role: 'builder' }, harness)
    ).toEqual({ status: 'stored' });
    // … and a redelivery on today's clock supplies text that must still be discarded (prd R5/R6).
    expect(
      await writeDelivery(
        sessionId,
        chatroomId,
        { messageId, taskId, role: 'builder', text: 'late text' },
        harness
      )
    ).toEqual({ status: 'stored' });

    const record = await readRecord(sessionId, chatroomId, messageId, harness);
    if (record.kind !== 'record') throw new Error(`expected record, got ${record.kind}`);
    expect(record.deliveryPrompt).toEqual({ kind: 'not_captured' });
  });

  test('a later capture does not touch an already-captured record', async () => {
    const sessionId = await newOwner();
    const chatroomId = await createRoom(sessionId);
    const first = await sendHandoff(sessionId, chatroomId, 'planner', 'builder', 'First');

    const systemKey = uuid();
    await writeSystem(sessionId, chatroomId, 'builder', systemKey, {
      kind: 'dedicated_system',
      text: 'instructions captured earlier',
    });
    await writeDelivery(sessionId, chatroomId, {
      messageId: first.messageId,
      taskId: first.taskId,
      role: 'builder',
      systemKey,
      text: 'delivery captured earlier',
    });
    const captured = await readRecord(sessionId, chatroomId, first.messageId);
    if (captured.kind !== 'record') throw new Error(`expected record, got ${captured.kind}`);
    expect(captured.systemPrompt).toMatchObject({
      kind: 'captured',
      text: 'instructions captured earlier',
    });
    expect(captured.deliveryPrompt).toMatchObject({
      kind: 'captured',
      text: 'delivery captured earlier',
    });

    // A second room captures different text with the same code; the first record is byte-identical.
    const otherRoom = await createRoom(sessionId);
    const second = await sendHandoff(sessionId, otherRoom, 'planner', 'builder', 'Second');
    const secondKey = uuid();
    await writeSystem(sessionId, otherRoom, 'builder', secondKey, {
      kind: 'dedicated_system',
      text: 'later instructions',
    });
    await writeDelivery(sessionId, otherRoom, {
      messageId: second.messageId,
      taskId: second.taskId,
      role: 'builder',
      systemKey: secondKey,
      text: 'later delivery',
    });

    expect(await readRecord(sessionId, chatroomId, first.messageId)).toEqual(captured);
  });
});

// ─── 18. Bounded capture ───────────────────────────────────────────────────

describe('bounded capture', () => {
  async function limitedRoom(limits: { bytesWritten: number }) {
    const limited = convexTest({ schema, modules, transactionLimits: limits });
    const sessionId = `prompt-record-limited-${suffix()}` as SessionId;
    await login(limited, sessionId);
    const chatroomId = await createRoom(sessionId, 'duo', limited);
    const result = await limited.mutation(api.messages.handoff, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      content: 'Bounded handoff',
      targetRole: 'builder',
    });
    return { limited, sessionId, chatroomId, result };
  }

  test('skips the template capture when the handoff transaction lacks headroom', async () => {
    const { limited, chatroomId, result } = await limitedRoom({ bytesWritten: 1_500_000 });

    expect(result.success).toBe(true);
    expect(result.messageId).not.toBeNull();
    expect(result.newTaskId).not.toBeNull();

    const messages = await limited.run((ctx) =>
      ctx.db
        .query('chatroom_messages')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
    expect(messages.some((message) => message._id === result.messageId)).toBe(true);
    const snapshots = await limited.run((ctx) =>
      ctx.db.query('chatroom_promptSnapshots').collect()
    );
    expect(snapshots).toEqual([]);
  });

  test('commits the header when the delivery artifact subtransaction cannot write', async () => {
    const { limited, sessionId, chatroomId, result } = await limitedRoom({
      bytesWritten: 300 * 1024,
    });
    if (result.messageId === null || result.newTaskId === null) {
      throw new Error('limited handoff did not produce a message and task');
    }

    const systemKey = uuid();
    await limited.mutation(api.promptRecords.writeSystemPrompt, {
      sessionId,
      chatroomId,
      role: 'builder',
      systemKey,
      observedAt: Date.now(),
      body: { kind: 'combined_init', text: 'system text' },
    });

    const bigText = 'b'.repeat(PROMPT_ARTIFACT_MAX_BYTES - 1024);
    expect(
      await limited.mutation(api.promptRecords.writeDeliveredPrompt, {
        sessionId,
        chatroomId,
        messageId: result.messageId,
        taskId: result.newTaskId,
        role: 'builder',
        deliveryKind: 'cli_get_next_task',
        attemptId: uuid(),
        observedAt: Date.now(),
        systemKey,
        text: bigText,
      })
    ).toEqual({ status: 'stored' });

    const header = await limited.run((ctx) =>
      ctx.db
        .query('chatroom_promptDeliveries')
        .withIndex('by_chatroom_message_deliveredAt', (q) =>
          q.eq('chatroomId', chatroomId).eq('messageId', result.messageId!)
        )
        .first()
    );
    expect(header).not.toBeNull();
    expect(header?.deliverySnapshotId).toBeUndefined();

    const record = await limited.query(api.promptRecords.getRecord, {
      sessionId,
      chatroomId,
      messageId: result.messageId,
    });
    if (record.kind !== 'record') throw new Error(`expected record, got ${record.kind}`);
    expect(record.deliveryPrompt).toEqual({ kind: 'not_captured' });
    expect(record.systemPrompt.kind).toBe('captured');
  });
});

// ─── 18. No text on the timeline ──────────────────────────────────────────

describe('timeline projection', () => {
  test('never carries captured prompt text', async () => {
    const sessionId = await newOwner();
    const chatroomId = await createRoom(sessionId);
    const messageId = await sendUserMessage(sessionId, chatroomId, 'timeline anchor');
    const { messageId: handoffId, taskId } = await sendHandoff(
      sessionId,
      chatroomId,
      'planner',
      'builder'
    );

    const secretSystem = 'SYSTEM-PROMPT-SECRET';
    const secretDelivery = 'DELIVERY-PROMPT-SECRET';
    const secretTemplate = 'TEMPLATE-SECRET';
    const systemKey = uuid();
    await writeSystem(sessionId, chatroomId, 'builder', systemKey, {
      kind: 'combined_init',
      text: secretSystem,
    });
    await writeDelivery(sessionId, chatroomId, {
      messageId: handoffId,
      taskId,
      role: 'builder',
      systemKey,
      text: secretDelivery,
    });
    await t.run((ctx) =>
      ctx.db.insert('chatroom_promptSnapshots', {
        chatroomId,
        kind: 'template',
        key: handoffId,
        role: 'builder',
        capturedAt: Date.now(),
        fromRole: 'planner',
        targetRole: 'builder',
        teamId: 'duo',
        mode: 'code',
        body: { kind: 'text', text: secretTemplate },
      })
    );

    const page = await t.query(api.conversation.listPageMessages, {
      sessionId,
      chatroomId,
      pageId: messageId,
      paginationOpts: { numItems: 100, cursor: null },
    });
    const tail = await t.query(api.conversation.subscribePageTail, {
      sessionId,
      chatroomId,
      afterCreationTime: 0,
      endExclusive: null,
    });
    const serialized = JSON.stringify({ page, tail });
    for (const secret of [secretSystem, secretDelivery, secretTemplate]) {
      expect(serialized).not.toContain(secret);
    }
  });
});
