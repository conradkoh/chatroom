// @vitest-environment node
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Effect, Layer } from 'effect';
import { afterEach, expect, test, vi } from 'vitest';

import {
  downloadCompleteMessagesEffect,
  downloadMessagesEffect,
} from '../../../../packages/cli/src/commands/messages/download.js';
import { MessagesFsServiceLive } from '../../../../packages/cli/src/commands/messages/messages-fs-service.js';
import { taskReadEffect } from '../../../../packages/cli/src/commands/task/read/index.js';
import { commandServicesLayerFromDeps } from '../../../../packages/cli/src/infrastructure/services/index.js';
import { api, internal } from '../../convex/_generated/api';
import type { Doc, Id } from '../../convex/_generated/dataModel';
import { t } from '../../test.setup';
import { createDuoTeamChatroom, createTestSession, joinParticipant } from '../helpers/integration';

afterEach(() => vi.restoreAllMocks());

async function setup(suffix: string) {
  const { sessionId, userId } = await createTestSession(`attachment-session-${suffix}`);
  const chatroomId = await createDuoTeamChatroom(sessionId);
  await joinParticipant(sessionId, chatroomId, 'builder');
  const layer = commandServicesLayerFromDeps({
    backend: {
      query: (endpoint, args) => t.query(endpoint, args),
      mutation: (endpoint, args) => t.mutation(endpoint, args),
    },
    session: {
      getSessionId: async () => sessionId,
      getConvexUrl: () => 'http://test:3210',
      getOtherSessionUrls: async () => [],
    },
  });
  return { sessionId, userId, chatroomId, layer };
}

type Fixture = Awaited<ReturnType<typeof setup>>;
async function insertMessage(
  fixture: Fixture,
  content: string,
  extra: Partial<Doc<'chatroom_messages'>> = {}
) {
  return t.run((ctx) =>
    ctx.db.insert('chatroom_messages', {
      chatroomId: fixture.chatroomId,
      content,
      senderRole: 'user',
      type: 'message',
      ...extra,
    })
  );
}
async function insertTask(fixture: Fixture, attachedMessageIds: Id<'chatroom_messages'>[]) {
  const sourceMessageId = await insertMessage(fixture, 'Resume the attached discussion', {
    attachedMessageIds,
  });
  const taskId = await t.run((ctx) =>
    ctx.db.insert('chatroom_tasks', {
      chatroomId: fixture.chatroomId,
      content: 'Resume the attached discussion',
      sourceMessageId,
      status: 'in_progress',
      assignedTo: 'builder',
      createdBy: 'user',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      queuePosition: 1,
    })
  );
  return { taskId, sourceMessageId };
}
async function readBoth(fixture: Fixture, taskId: Id<'chatroom_tasks'>) {
  const delivery = await t.query(api.messages.getTaskDeliveryPrompt, {
    sessionId: fixture.sessionId,
    chatroomId: fixture.chatroomId,
    role: 'builder',
    taskId,
    convexUrl: 'http://test:3210',
  });
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  await Effect.runPromise(
    taskReadEffect(fixture.chatroomId, { role: 'builder', taskId }).pipe(
      Effect.provide(fixture.layer)
    )
  );
  const readOutput = log.mock.calls.map((call) => call.join(' ')).join('\n');
  log.mockRestore();
  return [delivery.fullCliOutput, readOutput];
}

async function seedLargeSession(fixture: Fixture) {
  const selected = [await insertMessage(fixture, 'Old session', { startInNewSession: true })];
  const excluded: Id<'chatroom_messages'>[] = [];
  for (let offset = 0; offset < 5100; offset += 100) {
    const batch = await t.run(async (ctx) => {
      const timeline: Id<'chatroom_messages'>[] = [];
      const other: Id<'chatroom_messages'>[] = [];
      for (let index = offset; index < offset + 100; index += 1) {
        timeline.push(
          await ctx.db.insert('chatroom_messages', {
            chatroomId: fixture.chatroomId,
            senderRole: 'builder',
            type: 'message',
            content: `Reply ${index}`,
          })
        );
      }
      for (const type of ['join', 'progress'] as const) {
        other.push(
          await ctx.db.insert('chatroom_messages', {
            chatroomId: fixture.chatroomId,
            senderRole: 'builder',
            type,
            content: type,
          })
        );
      }
      return { timeline, other };
    });
    selected.push(...batch.timeline);
    excluded.push(...batch.other);
  }
  excluded.push(await insertMessage(fixture, 'Later session', { startInNewSession: true }));
  excluded.push(await insertMessage(fixture, 'Later reply', { senderRole: 'builder' }));
  return { selected, excluded };
}

test('delivers old-session context and downloads every selected timeline row above the bounded cap', async () => {
  const fixture = await setup('complete');
  const { selected, excluded } = await seedLargeSession(fixture);
  const marker = selected[0]!;
  const attached = selected[5050]!;
  const { taskId } = await insertTask(fixture, [attached]);
  const outputs = await readBoth(fixture, taskId);
  for (const output of outputs) {
    expect(output).toContain(`message-id="${attached}" session-id="${marker}"`);
    expect(output).toContain(
      `chatroom messages download-complete --chatroom-id="${fixture.chatroomId}" --role="builder" --session-id="${marker}"`
    );
    expect(output).not.toContain('--max-messages');
  }
  const dir = await mkdtemp(join(tmpdir(), 'attachment-session-'));
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const layer = Layer.mergeAll(fixture.layer, MessagesFsServiceLive);
    const completeDir = join(dir, 'complete');
    await Effect.runPromise(
      downloadCompleteMessagesEffect(fixture.chatroomId, {
        role: 'builder',
        sessionId: marker,
        outputDir: completeDir,
      }).pipe(Effect.provide(layer))
    );
    const manifest = JSON.parse(await readFile(join(completeDir, 'manifest.json'), 'utf8'));
    expect(manifest).toMatchObject({
      count: 5101,
      session: { messageCount: 5101 },
      complete: true,
      truncated: false,
    });
    const ids = manifest.messages.map((entry: { id: string }) => entry.id);
    expect(ids).toEqual(selected);
    expect(new Set(ids).size).toBe(5101);
    expect(ids).toContain(attached);
    for (const id of excluded) expect(ids).not.toContain(id);
    expect(await readdir(completeDir)).toHaveLength(5102);
    for (let offset = 0; offset < manifest.messages.length; offset += 50) {
      const contents = await Promise.all(
        manifest.messages
          .slice(offset, offset + 50)
          .map((entry: { file: string }) => readFile(join(completeDir, entry.file), 'utf8'))
      );
      for (const content of contents) expect(content).toContain(' | ');
    }
    const boundedDir = join(dir, 'bounded');
    await Effect.runPromise(
      downloadMessagesEffect(fixture.chatroomId, {
        role: 'builder',
        sessionId: marker,
        maxMessages: '5000',
        outputDir: boundedDir,
      }).pipe(Effect.provide(layer))
    );
    const bounded = JSON.parse(await readFile(join(boundedDir, 'manifest.json'), 'utf8'));
    expect(bounded).toMatchObject({
      count: 5000,
      session: { messageCount: 5000 },
      complete: false,
      truncated: true,
    });
    expect(bounded.messages.map((entry: { id: string }) => entry.id)).toEqual(
      selected.slice(0, 5000)
    );
    expect(await readdir(boundedDir)).toHaveLength(5001);
    expect(log.mock.calls.flat().join('\n')).toContain('the 5000-message limit was reached');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 120000);

test('resolves each attachment independently and preserves listTasks shape and deleted omission', async () => {
  const fixture = await setup('contexts');
  const before = await insertMessage(fixture, 'Before markers');
  const first = await insertMessage(fixture, 'First marker', { startInNewSession: true });
  const old = await insertMessage(fixture, 'Old reply', { senderRole: 'builder' });
  await insertMessage(fixture, 'Invalid agent marker', {
    senderRole: 'builder',
    startInNewSession: true,
  });
  await insertMessage(fixture, 'Invalid type marker', {
    type: 'progress',
    startInNewSession: true,
  });
  const afterInvalid = await insertMessage(fixture, 'After invalid markers');
  const second = await insertMessage(fixture, 'Second marker', { startInNewSession: true });
  const newer = await insertMessage(fixture, 'New reply');
  const deleted = await insertMessage(fixture, 'Deleted attachment');
  const { taskId } = await insertTask(fixture, [
    before,
    first,
    old,
    afterInvalid,
    newer,
    deleted,
    old,
  ]);
  await t.run((ctx) => ctx.db.delete('chatroom_messages', deleted));
  for (let read = 0; read < 2; read += 1) {
    const outputs = await readBoth(fixture, taskId);
    for (const output of outputs) {
      expect(output).toContain('This message predates the first New Session marker.');
      for (const id of [first, old, afterInvalid])
        expect(output).toContain(`message-id="${id}" session-id="${first}"`);
      expect(output).toContain(`message-id="${newer}" session-id="${second}"`);
      expect(output).not.toContain(`message-id="${deleted}"`);
      expect(output.split(`message-id="${old}"`).length - 1).toBe(2);
    }
  }
  const tasks = await t.query(api.tasks.listTasks, {
    sessionId: fixture.sessionId,
    chatroomId: fixture.chatroomId,
  });
  const task = tasks.find((task) => task._id === taskId)!;
  expect(task.attachedMessages).toHaveLength(6);
  for (const message of task.attachedMessages!) expect(message).not.toHaveProperty('sessionId');
});

test('rejects foreign task source messages and hides attachments from legacy cross-room links', async () => {
  const owner = await setup('foreign-source-owner');
  const reader = await setup('foreign-source-reader');
  const foreignAttachment = await insertMessage(owner, 'Private attached message', {
    senderRole: 'builder',
    startInNewSession: true,
  });
  const foreignSource = await insertMessage(owner, 'Private source message', {
    attachedMessageIds: [foreignAttachment],
    attachedSnippets: [
      {
        reference: 'private.md',
        fileSource: 'workspace',
        selectedContent: 'Private snippet content',
      },
    ],
  });

  await expect(
    t.mutation(api.tasks.createTask, {
      sessionId: reader.sessionId,
      chatroomId: reader.chatroomId,
      content: 'Attempt foreign source link',
      createdBy: 'user',
      sourceMessageId: foreignSource,
    })
  ).rejects.toThrow('Source message must belong to the task chatroom');

  const legacyTaskId = await t.run((ctx) =>
    ctx.db.insert('chatroom_tasks', {
      chatroomId: reader.chatroomId,
      content: 'Legacy task with foreign source link',
      sourceMessageId: foreignSource,
      status: 'pending',
      assignedTo: 'builder',
      createdBy: 'user',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      queuePosition: 1,
    })
  );

  const listed = await t.query(api.tasks.listTasks, {
    sessionId: reader.sessionId,
    chatroomId: reader.chatroomId,
  });
  const listedTask = listed.find((task) => task._id === legacyTaskId)!;
  expect(listedTask).not.toHaveProperty('attachedMessages');
  expect(listedTask).not.toHaveProperty('attachedSnippets');

  const read = await t.mutation(api.tasks.readTask, {
    sessionId: reader.sessionId,
    chatroomId: reader.chatroomId,
    role: 'builder',
    taskId: legacyTaskId,
  });
  expect(read).not.toHaveProperty('attachedMessages');
  expect(read).not.toHaveProperty('attachedSnippets');
  expect(JSON.stringify({ listedTask, read })).not.toContain('Private attached message');
  expect(JSON.stringify({ listedTask, read })).not.toContain('Private snippet content');
  expect(JSON.stringify({ listedTask, read })).not.toContain(foreignAttachment);
});

test('rejects foreign enqueue attachments and omits legacy foreign rows from task and delivery reads', async () => {
  const owner = await setup('foreign-attachment-owner');
  const reader = await setup('foreign-attachment-reader');
  const foreignSessionMarker = await insertMessage(owner, 'Foreign session marker', {
    senderRole: 'user',
    startInNewSession: true,
  });
  const foreignAttachment = await insertMessage(owner, 'Private attached message', {
    senderRole: 'builder',
  });
  const sameRoomAttachment = await insertMessage(reader, 'Same-room attached message', {
    senderRole: 'builder',
  });

  await expect(
    t.mutation(api.messages.enqueueMessageAtFront, {
      sessionId: reader.sessionId,
      chatroomId: reader.chatroomId,
      content: 'Rejected foreign enqueue',
      attachedMessageIds: [foreignAttachment],
    })
  ).rejects.toThrow('message belongs to different chatroom');

  const queuedOrPersisted = await t.run(async (ctx) => {
    const queued = await ctx.db
      .query('chatroom_messageQueue')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', reader.chatroomId))
      .collect();
    const persisted = await ctx.db
      .query('chatroom_messages')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', reader.chatroomId))
      .collect();
    return [...queued, ...persisted];
  });
  expect(queuedOrPersisted.some((message) => message.content === 'Rejected foreign enqueue')).toBe(
    false
  );

  const sourceMessageId = await insertMessage(reader, 'Legacy mixed-room source', {
    attachedMessageIds: [sameRoomAttachment, foreignAttachment],
  });
  const created = await t.mutation(api.tasks.createTask, {
    sessionId: reader.sessionId,
    chatroomId: reader.chatroomId,
    content: 'Read the attached discussion',
    createdBy: 'user',
    sourceMessageId,
  });
  const taskId = created.taskId;

  const queuedMessageId = await t.mutation(api.messages.enqueueMessageAtFront, {
    sessionId: reader.sessionId,
    chatroomId: reader.chatroomId,
    content: 'Valid same-room enqueue',
    attachedMessageIds: [sameRoomAttachment],
  });
  const queuedMessages = await t.query(api.messages.listQueued, {
    sessionId: reader.sessionId,
    chatroomId: reader.chatroomId,
  });
  expect(
    queuedMessages.find((message) => message._id === queuedMessageId)?.attachedMessageIds
  ).toEqual([sameRoomAttachment]);

  const listedTasks = await t.query(api.tasks.listTasks, {
    sessionId: reader.sessionId,
    chatroomId: reader.chatroomId,
  });
  const listedTask = listedTasks.find((task) => task._id === taskId)!;
  expect(listedTask.attachedMessages?.map((message) => message._id)).toEqual([sameRoomAttachment]);
  expect(JSON.stringify(listedTask)).not.toContain('Private attached message');
  expect(JSON.stringify(listedTask)).not.toContain(foreignAttachment);
  expect(JSON.stringify(listedTask)).not.toContain(foreignSessionMarker);

  const read = await t.mutation(api.tasks.readTask, {
    sessionId: reader.sessionId,
    chatroomId: reader.chatroomId,
    role: 'builder',
    taskId,
  });
  expect(read.attachedMessages?.map((message) => message._id)).toEqual([sameRoomAttachment]);
  expect(JSON.stringify(read)).not.toContain('Private attached message');
  expect(JSON.stringify(read)).not.toContain(foreignAttachment);
  expect(JSON.stringify(read)).not.toContain(foreignSessionMarker);

  const delivery = await t.query(api.messages.getTaskDeliveryPrompt, {
    sessionId: reader.sessionId,
    chatroomId: reader.chatroomId,
    role: 'builder',
    taskId,
    convexUrl: 'http://test:3210',
  });
  expect(delivery.fullCliOutput).toContain(`message-id="${sameRoomAttachment}"`);
  expect(delivery.fullCliOutput).not.toContain('Private attached message');
  expect(delivery.fullCliOutput).not.toContain(String(foreignAttachment));
  expect(delivery.fullCliOutput).not.toContain(String(foreignSessionMarker));
});

test('rejects foreign task and backlog enqueue attachments and preserves same-room references', async () => {
  const owner = await setup('legacy-foreign-owner');
  const reader = await setup('legacy-foreign-reader');
  const { taskId: foreignTaskId } = await insertTask(owner, []);
  const foreignBacklogItemId = await t.mutation(api.backlog.createBacklogItem, {
    sessionId: owner.sessionId,
    chatroomId: owner.chatroomId,
    content: 'Private foreign backlog item',
    createdBy: 'user',
  });
  const { taskId: sameRoomTaskId } = await insertTask(reader, []);
  const sameRoomBacklogItemId = await t.mutation(api.backlog.createBacklogItem, {
    sessionId: reader.sessionId,
    chatroomId: reader.chatroomId,
    content: 'Visible same-room backlog item',
    createdBy: 'user',
  });

  await expect(
    t.mutation(api.messages.enqueueMessageAtFront, {
      sessionId: reader.sessionId,
      chatroomId: reader.chatroomId,
      content: 'Rejected foreign task enqueue',
      attachedTaskIds: [foreignTaskId],
    })
  ).rejects.toThrow('task belongs to different chatroom');
  await expect(
    t.mutation(api.messages.enqueueMessageAtFront, {
      sessionId: reader.sessionId,
      chatroomId: reader.chatroomId,
      content: 'Rejected foreign backlog enqueue',
      attachedBacklogItemIds: [foreignBacklogItemId],
    })
  ).rejects.toThrow('item belongs to different chatroom');

  const validQueueId = await t.mutation(api.messages.enqueueMessageAtFront, {
    sessionId: reader.sessionId,
    chatroomId: reader.chatroomId,
    content: 'Valid same-room references',
    attachedTaskIds: [sameRoomTaskId],
    attachedBacklogItemIds: [sameRoomBacklogItemId],
  });
  const queued = await t.query(api.messages.listQueued, {
    sessionId: reader.sessionId,
    chatroomId: reader.chatroomId,
  });
  const validQueueRow = queued.find((message) => message._id === validQueueId);
  expect(validQueueRow?.attachedTasks?.map((task) => task._id)).toEqual([sameRoomTaskId]);
  expect(validQueueRow?.attachedBacklogItems?.map((item) => item.id)).toEqual([
    sameRoomBacklogItemId,
  ]);
});

test('omits legacy foreign task and backlog references from list, read, and delivery', async () => {
  const owner = await setup('legacy-read-owner');
  const reader = await setup('legacy-read-reader');
  const { taskId: foreignTaskId } = await insertTask(owner, []);
  const { taskId: sameRoomTaskId } = await insertTask(reader, []);
  await t.run((ctx) => ctx.db.patch(foreignTaskId, { content: 'Private foreign task content' }));
  const foreignBacklogItemId = await t.mutation(api.backlog.createBacklogItem, {
    sessionId: owner.sessionId,
    chatroomId: owner.chatroomId,
    content: 'Private foreign backlog content',
    createdBy: 'user',
  });
  const sameRoomBacklogItemId = await t.mutation(api.backlog.createBacklogItem, {
    sessionId: reader.sessionId,
    chatroomId: reader.chatroomId,
    content: 'Visible same-room backlog content',
    createdBy: 'user',
  });
  const sourceMessageId = await insertMessage(reader, 'Legacy mixed-room task source', {
    attachedTaskIds: [sameRoomTaskId, foreignTaskId],
    attachedBacklogItemIds: [sameRoomBacklogItemId, foreignBacklogItemId],
  });
  const taskId = await t.run((ctx) =>
    ctx.db.insert('chatroom_tasks', {
      chatroomId: reader.chatroomId,
      content: 'Read the mixed-room attachments',
      sourceMessageId,
      status: 'in_progress',
      assignedTo: 'builder',
      createdBy: 'user',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      queuePosition: 1,
    })
  );

  const listedTasks = await t.query(api.tasks.listTasks, {
    sessionId: reader.sessionId,
    chatroomId: reader.chatroomId,
  });
  const listedTask = listedTasks.find((task) => task._id === taskId)!;
  expect(listedTask.attachedTasks?.map((task) => task._id)).toEqual([sameRoomTaskId]);
  expect(listedTask.attachedTasks?.[0]?.content).toBe('Resume the attached discussion');
  expect(listedTask.attachedBacklogItems?.map((item) => item.id)).toEqual([sameRoomBacklogItemId]);
  expect(JSON.stringify(listedTask)).not.toContain(foreignTaskId);
  expect(JSON.stringify(listedTask)).not.toContain('Private foreign task content');
  expect(JSON.stringify(listedTask)).not.toContain(foreignBacklogItemId);
  expect(JSON.stringify(listedTask)).not.toContain('Private foreign backlog content');

  const read = await t.mutation(api.tasks.readTask, {
    sessionId: reader.sessionId,
    chatroomId: reader.chatroomId,
    role: 'builder',
    taskId,
  });
  expect(read.attachedTasks?.map((task) => task._id)).toEqual([sameRoomTaskId]);
  expect(read.attachedTasks?.[0]?.content).toBe('Resume the attached discussion');
  expect(read.attachedBacklogItems?.map((item) => item.id)).toEqual([sameRoomBacklogItemId]);
  expect(JSON.stringify(read)).not.toContain(foreignTaskId);
  expect(JSON.stringify(read)).not.toContain('Private foreign task content');
  expect(JSON.stringify(read)).not.toContain(foreignBacklogItemId);
  expect(JSON.stringify(read)).not.toContain('Private foreign backlog content');

  const delivery = await t.query(api.messages.getTaskDeliveryPrompt, {
    sessionId: reader.sessionId,
    chatroomId: reader.chatroomId,
    role: 'builder',
    taskId,
    convexUrl: 'http://test:3210',
  });
  expect(delivery.fullCliOutput).toContain(String(sameRoomTaskId));
  expect(delivery.fullCliOutput).toContain('Resume the attached discussion');
  expect(delivery.fullCliOutput).toContain('Visible same-room backlog content');
  expect(delivery.fullCliOutput).not.toContain(String(foreignTaskId));
  expect(delivery.fullCliOutput).not.toContain('Private foreign task content');
  expect(delivery.fullCliOutput).not.toContain(String(foreignBacklogItemId));
  expect(delivery.fullCliOutput).not.toContain('Private foreign backlog content');
});

test('filters legacy foreign message references from queue and timeline enrichment', async () => {
  const owner = await setup('legacy-foreign-message-owner');
  const reader = await setup('legacy-foreign-message-reader');
  const foreignMarker = await insertMessage(owner, 'Foreign session marker', {
    senderRole: 'user',
    startInNewSession: true,
  });
  const foreignMessage = await insertMessage(owner, 'Private legacy attachment');
  const sameRoomMessage = await insertMessage(reader, 'Visible same-room attachment');
  const timelineMarker = await insertMessage(reader, 'Reader session marker', {
    senderRole: 'user',
    startInNewSession: true,
  });
  const timelineMessage = await insertMessage(reader, 'Legacy mixed-room timeline row', {
    attachedMessageIds: [sameRoomMessage, foreignMessage, foreignMarker],
  });
  const timeline = await t.query(api.conversation.listSessionMessages, {
    sessionId: reader.sessionId,
    chatroomId: reader.chatroomId,
    sessionMarkerId: timelineMarker,
    endExclusive: null,
    paginationOpts: { numItems: 10, cursor: null },
  });
  const timelineRow = timeline.page.find((message) => message._id === timelineMessage);
  expect(timelineRow?.attachedMessages?.map((message) => message._id)).toEqual([sameRoomMessage]);
  expect(JSON.stringify(timelineRow)).not.toContain('Private legacy attachment');
  expect(JSON.stringify(timelineRow)).not.toContain(String(foreignMessage));
  expect(JSON.stringify(timelineRow)).not.toContain(String(foreignMarker));

  const legacyQueueId = await t.run((ctx) =>
    ctx.db.insert('chatroom_messageQueue', {
      chatroomId: reader.chatroomId,
      senderRole: 'user',
      content: 'Legacy mixed-room queue row',
      type: 'message',
      queuePosition: 1,
      attachedMessageIds: [sameRoomMessage, foreignMessage, foreignMarker],
    })
  );
  const queueWithLegacyRow = await t.query(api.messages.listQueued, {
    sessionId: reader.sessionId,
    chatroomId: reader.chatroomId,
  });
  const legacyQueueRow = queueWithLegacyRow.find((message) => message._id === legacyQueueId);
  expect(legacyQueueRow?.attachedMessages?.map((message) => message._id)).toEqual([
    sameRoomMessage,
  ]);
  expect(JSON.stringify(legacyQueueRow)).not.toContain('Private legacy attachment');
  expect(JSON.stringify(legacyQueueRow)).not.toContain(String(foreignMessage));
  expect(JSON.stringify(legacyQueueRow)).not.toContain(String(foreignMarker));
});

test('resolves parent backlog attachments for ephemeral enqueue, queue, task reads, and delivery', async () => {
  const fixture = await setup('ephemeral-backlog');
  const childChatroomId = await t.run(async (ctx) => {
    const parent = await ctx.db.get('chatroom_rooms', fixture.chatroomId);
    if (!parent) throw new Error('Parent chatroom not found');
    return ctx.db.insert('chatroom_rooms', {
      status: 'active',
      ownerId: fixture.userId,
      type: 'ephemeral',
      parentChatroomId: fixture.chatroomId,
      name: 'ephemeral attachment test',
      teamId: parent.teamId,
      teamName: parent.teamName,
      teamRoles: parent.teamRoles,
      teamEntryPoint: parent.teamEntryPoint,
    });
  });
  const childFixture: Fixture = { ...fixture, chatroomId: childChatroomId };
  const backlogItemId = await t.mutation(api.backlog.createBacklogItem, {
    sessionId: fixture.sessionId,
    chatroomId: childChatroomId,
    content: 'Parent backlog item from ephemeral child',
    createdBy: 'user',
  });
  await t.run((ctx) =>
    ctx.db.insert('chatroom_tasks', {
      chatroomId: childChatroomId,
      content: 'Existing child task keeps the new message queued',
      status: 'in_progress',
      assignedTo: 'builder',
      createdBy: 'user',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      queuePosition: 1,
    })
  );

  const queuedMessageId = await t.mutation(api.messages.enqueueMessageAtFront, {
    sessionId: fixture.sessionId,
    chatroomId: childChatroomId,
    content: 'Queue with parent backlog attachment',
    attachedBacklogItemIds: [backlogItemId],
  });
  const queued = await t.query(api.messages.listQueued, {
    sessionId: fixture.sessionId,
    chatroomId: childChatroomId,
  });
  const queuedRow = queued.find((message) => message._id === queuedMessageId)!;
  expect(queuedRow.attachedBacklogItemIds).toEqual([backlogItemId]);
  expect(queuedRow.attachedBacklogItems).toEqual([
    { id: backlogItemId, content: 'Parent backlog item from ephemeral child', status: 'backlog' },
  ]);

  const sourceMessageId = await insertMessage(childFixture, 'Task source with parent backlog', {
    attachedBacklogItemIds: [backlogItemId],
  });
  const taskId = await t.run((ctx) =>
    ctx.db.insert('chatroom_tasks', {
      chatroomId: childChatroomId,
      content: 'Read the parent backlog attachment',
      sourceMessageId,
      status: 'in_progress',
      assignedTo: 'builder',
      createdBy: 'user',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      queuePosition: 1,
    })
  );

  const listedTasks = await t.query(api.tasks.listTasks, {
    sessionId: fixture.sessionId,
    chatroomId: childChatroomId,
  });
  expect(listedTasks.find((task) => task._id === taskId)?.attachedBacklogItems).toEqual([
    { id: backlogItemId, content: 'Parent backlog item from ephemeral child', status: 'backlog' },
  ]);
  const read = await t.mutation(api.tasks.readTask, {
    sessionId: fixture.sessionId,
    chatroomId: childChatroomId,
    role: 'builder',
    taskId,
  });
  expect(read.attachedBacklogItems).toEqual([
    { id: backlogItemId, content: 'Parent backlog item from ephemeral child', status: 'backlog' },
  ]);
  const delivery = await t.query(api.messages.getTaskDeliveryPrompt, {
    sessionId: fixture.sessionId,
    chatroomId: childChatroomId,
    role: 'builder',
    taskId,
    convexUrl: 'http://test:3210',
  });
  expect(delivery.fullCliOutput).toContain('Parent backlog item from ephemeral child');
});

test('keeps child history and task reads available after its parent is deleted', async () => {
  const fixture = await setup('ephemeral-orphan');
  const childChatroomId = await t.run(async (ctx) => {
    const parent = await ctx.db.get('chatroom_rooms', fixture.chatroomId);
    if (!parent) throw new Error('Parent chatroom not found');
    return ctx.db.insert('chatroom_rooms', {
      status: 'active',
      ownerId: fixture.userId,
      type: 'ephemeral',
      parentChatroomId: fixture.chatroomId,
      name: 'orphan attachment test',
      teamId: parent.teamId,
      teamName: parent.teamName,
      teamRoles: parent.teamRoles,
      teamEntryPoint: parent.teamEntryPoint,
    });
  });
  const childFixture: Fixture = { ...fixture, chatroomId: childChatroomId };
  const backlogItemId = await t.mutation(api.backlog.createBacklogItem, {
    sessionId: fixture.sessionId,
    chatroomId: childChatroomId,
    content: 'Parent attachment that becomes unavailable',
    createdBy: 'user',
  });
  const marker = await insertMessage(childFixture, 'Child session', {
    startInNewSession: true,
  });
  const sourceMessageId = await insertMessage(childFixture, 'Child task source', {
    attachedBacklogItemIds: [backlogItemId],
  });
  const taskId = await t.run((ctx) =>
    ctx.db.insert('chatroom_tasks', {
      chatroomId: childChatroomId,
      content: 'Child-owned task',
      sourceMessageId,
      status: 'in_progress',
      assignedTo: 'builder',
      createdBy: 'user',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      queuePosition: 1,
    })
  );

  await t.mutation(internal.dev.deleteChatroomRowForProof, {
    chatroomId: fixture.chatroomId,
  });

  const history = await t.query(api.conversation.listSessionMessages, {
    sessionId: fixture.sessionId,
    chatroomId: childChatroomId,
    sessionMarkerId: marker,
    endExclusive: null,
    paginationOpts: { numItems: 20, cursor: null },
  });
  expect(history.page.map((message) => message.content)).toEqual([
    'Child session',
    'Child task source',
  ]);
  expect(
    history.page.find((message) => message._id === sourceMessageId)?.attachedBacklogItems
  ).toBe(undefined);

  const tasks = await t.query(api.tasks.listTasks, {
    sessionId: fixture.sessionId,
    chatroomId: childChatroomId,
  });
  expect(tasks.find((task) => task._id === taskId)?.content).toBe('Child-owned task');
  expect(tasks.find((task) => task._id === taskId)?.attachedBacklogItems).toBeUndefined();
  const read = await t.mutation(api.tasks.readTask, {
    sessionId: fixture.sessionId,
    chatroomId: childChatroomId,
    role: 'builder',
    taskId,
  });
  expect(read.content).toBe('Child-owned task');
  expect(read.attachedBacklogItems).toBeUndefined();
});

test('handles no markers and reflects pending marker policy changes on later reads', async () => {
  const fixture = await setup('toggle');
  const before = await insertMessage(fixture, 'No marker');
  const noMarkerTask = await insertTask(fixture, [before]);
  for (const output of await readBoth(fixture, noMarkerTask.taskId)) {
    expect(output).toContain('This message predates the first New Session marker.');
    expect(output).not.toContain('messages download-complete');
  }
  const first = await insertMessage(fixture, 'First', { startInNewSession: true });
  const pending = await insertMessage(fixture, 'Pending marker', { startInNewSession: true });
  const pendingTaskId = await t.run((ctx) =>
    ctx.db.insert('chatroom_tasks', {
      chatroomId: fixture.chatroomId,
      content: 'Pending',
      sourceMessageId: pending,
      status: 'pending',
      assignedTo: 'builder',
      createdBy: 'user',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      queuePosition: 2,
      startInNewSession: true,
    })
  );
  const attached = await insertMessage(fixture, 'After pending');
  const { taskId } = await insertTask(fixture, [attached]);
  for (const output of await readBoth(fixture, taskId))
    expect(output).toContain(`session-id="${pending}"`);
  await t.mutation(api.tasks.updateTaskStartInNewSession, {
    sessionId: fixture.sessionId,
    taskId: pendingTaskId,
    startInNewSession: false,
  });
  for (const output of await readBoth(fixture, taskId))
    expect(output).toContain(`session-id="${first}"`);
  const window = await t.query(api.conversation.listSessions, {
    sessionId: fixture.sessionId,
    chatroomId: fixture.chatroomId,
  });
  expect(window.sessions.map((session) => session.sessionId)).toEqual([first]);
});
