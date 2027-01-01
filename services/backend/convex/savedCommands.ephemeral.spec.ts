/**
 * savedCommands ephemeral behaviour
 *
 * Covers R1, R2, R3, R4, R6, R8, R9 and R10 from the PRD: an ephemeral
 * chatroom reads, creates, edits and deletes its main parent's
 * chatroom-scoped saved commands while the `user` scope stays unchanged.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { t } from '../test.setup';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { createTestSession } from '../tests/helpers/integration';

const FIXED_NOW = 1_700_000_000_000;

type ChatroomId = Id<'chatroom_rooms'>;

interface Owner {
  sessionId: SessionId;
  userId: Id<'users'>;
}

async function owner(label: string): Promise<Owner> {
  const { sessionId, userId } = await createTestSession(`saved-cmds-ephemeral-${label}`);
  return { sessionId, userId };
}

async function seedRoom(
  userId: Id<'users'>,
  fields: { name: string; type?: 'main' | 'ephemeral'; parentChatroomId?: ChatroomId }
): Promise<ChatroomId> {
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_rooms', {
      status: 'active',
      ownerId: userId,
      name: fields.name,
      ...(fields.type === undefined ? {} : { type: fields.type }),
      ...(fields.parentChatroomId === undefined
        ? {}
        : { parentChatroomId: fields.parentChatroomId }),
    })
  );
}

async function seedChild(
  userId: Id<'users'>,
  parentChatroomId: ChatroomId,
  name = 'child'
): Promise<ChatroomId> {
  return await seedRoom(userId, { name, type: 'ephemeral', parentChatroomId });
}

async function seedSetup(
  childId: ChatroomId,
  parentChatroomId: ChatroomId,
  userId: Id<'users'>
): Promise<void> {
  await t.run((ctx) =>
    ctx.db.insert('chatroom_ephemeralSetups', {
      chatroomId: childId,
      parentChatroomId,
      userId,
      idempotencyKey: `key-${childId}`,
      sourceMachineId: 'machine-a',
      sourceWorkingDir: '/work',
      createdAt: FIXED_NOW,
      updatedAt: FIXED_NOW,
    })
  );
}

async function seedCommand(fields: {
  chatroomId?: ChatroomId;
  ownerId?: Id<'users'>;
  name: string;
  prompt?: string;
}): Promise<Id<'chatroom_savedCommands'>> {
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_savedCommands', {
      type: 'prompt',
      scope: fields.chatroomId === undefined ? 'user' : 'chatroom',
      ...(fields.chatroomId === undefined ? {} : { chatroomId: fields.chatroomId }),
      ...(fields.ownerId === undefined ? {} : { ownerId: fields.ownerId }),
      name: fields.name,
      prompt: fields.prompt ?? `Prompt for ${fields.name}`,
      createdBy: 'user-1',
      createdAt: FIXED_NOW,
      updatedAt: FIXED_NOW,
    })
  );
}

async function readCommand(
  id: Id<'chatroom_savedCommands'>
): Promise<Doc<'chatroom_savedCommands'> | null> {
  return await t.run((ctx) => ctx.db.get('chatroom_savedCommands', id));
}

async function listFrom(chatroomId: ChatroomId, sessionId: SessionId) {
  return await t.query(api.savedCommands.listSavedCommands, { sessionId, chatroomId });
}

describe('savedCommands in ephemeral chatrooms', () => {
  test('R1: list from a child returns the parent rows and user rows, excludes child and foreign rows', async () => {
    const user = await owner('r1-list');
    const parentId = await seedRoom(user.userId, { name: 'parent', type: 'main' });
    const childId = await seedChild(user.userId, parentId);
    const foreignId = await seedRoom(user.userId, { name: 'foreign', type: 'main' });

    await seedCommand({ chatroomId: parentId, name: 'Zulu' });
    await seedCommand({ chatroomId: parentId, name: 'Alpha' });
    await seedCommand({ ownerId: user.userId, name: 'Beta' });
    await seedCommand({ chatroomId: childId, name: 'Stale child row' });
    await seedCommand({ chatroomId: foreignId, name: 'Foreign row' });

    const list = await listFrom(childId, user.sessionId);

    expect(list.map((c) => c.name)).toEqual(['Alpha', 'Beta', 'Zulu']);
  });

  test('R1: a completed child lists the same rows', async () => {
    const user = await owner('r1-completed');
    const parentId = await seedRoom(user.userId, { name: 'parent', type: 'main' });
    const childId = await seedChild(user.userId, parentId);
    await seedCommand({ chatroomId: parentId, name: 'Parent row' });
    await seedCommand({ ownerId: user.userId, name: 'User row' });

    const before = await listFrom(childId, user.sessionId);
    await t.run((ctx) => ctx.db.patch('chatroom_rooms', childId, { status: 'completed' }));
    const after = await listFrom(childId, user.sessionId);

    expect(after.map((c) => c.name)).toEqual(['Parent row', 'User row']);
    expect(after.map((c) => c._id)).toEqual(before.map((c) => c._id));
  });

  test('R2: create chatroom scope from a child stores the parent id', async () => {
    const user = await owner('r2-create');
    const parentId = await seedRoom(user.userId, { name: 'parent', type: 'main' });
    const childId = await seedChild(user.userId, parentId);

    const cmdId = await t.mutation(api.savedCommands.createSavedCommand, {
      sessionId: user.sessionId,
      chatroomId: childId,
      command: { type: 'prompt', scope: 'chatroom', name: 'Shared', prompt: 'Hello parent' },
    });

    const stored = await readCommand(cmdId);
    expect(stored?.chatroomId).toBe(parentId);

    const childRows = await t.run((ctx) =>
      ctx.db
        .query('chatroom_savedCommands')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', childId))
        .collect()
    );
    expect(childRows).toHaveLength(0);

    const fromParent = await listFrom(parentId, user.sessionId);
    expect(fromParent.filter((c) => c._id === cmdId)).toHaveLength(1);

    const fromChild = await listFrom(childId, user.sessionId);
    expect(fromChild.filter((c) => c._id === cmdId)).toHaveLength(1);
  });

  test('R3: create user scope from a child stores ownerId only and appears everywhere', async () => {
    const user = await owner('r3-user-scope');
    const parentId = await seedRoom(user.userId, { name: 'parent', type: 'main' });
    const childId = await seedChild(user.userId, parentId);
    const otherMainId = await seedRoom(user.userId, { name: 'other', type: 'main' });

    const cmdId = await t.mutation(api.savedCommands.createSavedCommand, {
      sessionId: user.sessionId,
      chatroomId: childId,
      command: { type: 'prompt', scope: 'user', name: 'Global', prompt: 'Everywhere' },
    });

    const stored = await readCommand(cmdId);
    expect(stored?.ownerId).toBe(user.userId);
    expect(stored?.chatroomId).toBeUndefined();

    const fromOther = await listFrom(otherMainId, user.sessionId);
    expect(fromOther.filter((c) => c._id === cmdId)).toHaveLength(1);

    const fromChild = await listFrom(childId, user.sessionId);
    expect(fromChild.filter((c) => c._id === cmdId)).toHaveLength(1);
  });

  test('R4: edit from a child changes the parent row', async () => {
    const user = await owner('r4-edit');
    const parentId = await seedRoom(user.userId, { name: 'parent', type: 'main' });
    const childId = await seedChild(user.userId, parentId);
    const parentCommandId = await seedCommand({ chatroomId: parentId, name: 'Old' });

    await t.mutation(api.savedCommands.updateSavedCommand, {
      sessionId: user.sessionId,
      commandId: parentCommandId,
      name: 'New',
      command: { type: 'prompt', prompt: 'Updated prompt' },
    });

    const stored = await readCommand(parentCommandId);
    expect(stored).toMatchObject({
      name: 'New',
      prompt: 'Updated prompt',
      scope: 'chatroom',
      chatroomId: parentId,
    });

    const fromParent = await listFrom(parentId, user.sessionId);
    expect(fromParent.map((c) => c.name)).toEqual(['New']);
    const fromChild = await listFrom(childId, user.sessionId);
    expect(fromChild.map((c) => c.name)).toEqual(['New']);
  });

  test('R4: scope change from a child targets the parent and clears the other owner field', async () => {
    const user = await owner('r4-scope-change');
    const parentId = await seedRoom(user.userId, { name: 'parent', type: 'main' });
    const childId = await seedChild(user.userId, parentId);
    const userCommandId = await seedCommand({ ownerId: user.userId, name: 'Movable' });

    await t.mutation(api.savedCommands.updateSavedCommand, {
      sessionId: user.sessionId,
      commandId: userCommandId,
      scope: 'chatroom',
      chatroomId: childId,
    });

    let stored = await readCommand(userCommandId);
    expect(stored?.scope).toBe('chatroom');
    expect(stored?.chatroomId).toBe(parentId);
    expect(stored?.ownerId).toBeUndefined();

    await t.mutation(api.savedCommands.updateSavedCommand, {
      sessionId: user.sessionId,
      commandId: userCommandId,
      scope: 'user',
    });

    stored = await readCommand(userCommandId);
    expect(stored?.scope).toBe('user');
    expect(stored?.ownerId).toBe(user.userId);
    expect(stored?.chatroomId).toBeUndefined();
  });

  test('R4: delete from a child removes the parent row', async () => {
    const user = await owner('r4-delete');
    const parentId = await seedRoom(user.userId, { name: 'parent', type: 'main' });
    const childId = await seedChild(user.userId, parentId);
    const parentCommandId = await seedCommand({ chatroomId: parentId, name: 'Bye' });

    await t.mutation(api.savedCommands.deleteSavedCommand, {
      sessionId: user.sessionId,
      commandId: parentCommandId,
    });

    expect(await readCommand(parentCommandId)).toBeNull();
    expect(await listFrom(parentId, user.sessionId)).toHaveLength(0);
    expect(await listFrom(childId, user.sessionId)).toHaveLength(0);
  });

  test('R6: duplicate names are checked against the parent chatroom', async () => {
    const user = await owner('r6-duplicate');
    const parentId = await seedRoom(user.userId, { name: 'parent', type: 'main' });
    const childId = await seedChild(user.userId, parentId);
    await seedCommand({ chatroomId: parentId, name: 'Foo' });

    await expect(
      t.mutation(api.savedCommands.createSavedCommand, {
        sessionId: user.sessionId,
        chatroomId: childId,
        command: { type: 'prompt', scope: 'chatroom', name: ' foo ', prompt: 'Duplicate' },
      })
    ).rejects.toMatchObject({ data: { code: 'COMMAND_NAME_DUPLICATE' } });

    const userCopyId = await t.mutation(api.savedCommands.createSavedCommand, {
      sessionId: user.sessionId,
      chatroomId: childId,
      command: { type: 'prompt', scope: 'user', name: 'Foo', prompt: 'User copy' },
    });
    expect(userCopyId).toBeDefined();
  });

  test('R8: a missing parent lists user-scoped rows only and still checks child access', async () => {
    const user = await owner('r8-missing-read');
    const parentId = await seedRoom(user.userId, { name: 'parent', type: 'main' });
    const childId = await seedChild(user.userId, parentId);
    await seedCommand({ ownerId: user.userId, name: 'Mine' });
    await seedCommand({ chatroomId: parentId, name: 'Orphaned' });
    await t.run((ctx) => ctx.db.delete('chatroom_rooms', parentId));

    const list = await listFrom(childId, user.sessionId);
    expect(list.map((c) => c.name)).toEqual(['Mine']);

    const other = await owner('r8-missing-read-other');
    await expect(listFrom(childId, other.sessionId)).rejects.toMatchObject({
      data: { code: 'ACCESS_DENIED' },
    });
  });

  test('R8: a missing parent rejects chatroom writes with INVALID_STATE and keeps user creates', async () => {
    const user = await owner('r8-missing-write');
    const parentId = await seedRoom(user.userId, { name: 'parent', type: 'main' });
    const childId = await seedChild(user.userId, parentId);
    await t.run((ctx) => ctx.db.delete('chatroom_rooms', parentId));

    await expect(
      t.mutation(api.savedCommands.createSavedCommand, {
        sessionId: user.sessionId,
        chatroomId: childId,
        command: { type: 'prompt', scope: 'chatroom', name: 'Denied', prompt: 'Hello' },
      })
    ).rejects.toMatchObject({ data: { code: 'INVALID_STATE' } });

    const userCreatedId = await t.mutation(api.savedCommands.createSavedCommand, {
      sessionId: user.sessionId,
      chatroomId: childId,
      command: { type: 'prompt', scope: 'user', name: 'Still works', prompt: 'Hello' },
    });
    const stored = await readCommand(userCreatedId);
    expect(stored?.ownerId).toBe(user.userId);
    expect(stored?.chatroomId).toBeUndefined();

    const userCommandId = await seedCommand({ ownerId: user.userId, name: 'Promote' });
    await expect(
      t.mutation(api.savedCommands.updateSavedCommand, {
        sessionId: user.sessionId,
        commandId: userCommandId,
        scope: 'chatroom',
        chatroomId: childId,
      })
    ).rejects.toMatchObject({ data: { code: 'INVALID_STATE' } });
  });

  test('R8: a corrupt child with no parent rejects reads and writes with INVALID_STATE', async () => {
    const user = await owner('r8-corrupt');
    const corruptId = await seedRoom(user.userId, { name: 'corrupt', type: 'ephemeral' });

    await expect(listFrom(corruptId, user.sessionId)).rejects.toMatchObject({
      data: { code: 'INVALID_STATE' },
    });
    await expect(
      t.mutation(api.savedCommands.createSavedCommand, {
        sessionId: user.sessionId,
        chatroomId: corruptId,
        command: { type: 'prompt', scope: 'chatroom', name: 'Nope', prompt: 'Hello' },
      })
    ).rejects.toMatchObject({ data: { code: 'INVALID_STATE' } });
  });

  test('R9: a legacy room with no type behaves as a main chatroom', async () => {
    const user = await owner('r9-legacy');
    const legacyId = await seedRoom(user.userId, { name: 'legacy' });

    const cmdId = await t.mutation(api.savedCommands.createSavedCommand, {
      sessionId: user.sessionId,
      chatroomId: legacyId,
      command: { type: 'prompt', scope: 'chatroom', name: 'Legacy', prompt: 'Hello' },
    });

    const stored = await readCommand(cmdId);
    expect(stored?.chatroomId).toBe(legacyId);

    const list = await listFrom(legacyId, user.sessionId);
    expect(list.map((c) => c.name)).toEqual(['Legacy']);

    await expect(
      t.mutation(api.savedCommands.createSavedCommand, {
        sessionId: user.sessionId,
        chatroomId: legacyId,
        command: { type: 'prompt', scope: 'chatroom', name: 'legacy', prompt: 'Duplicate' },
      })
    ).rejects.toMatchObject({ data: { code: 'COMMAND_NAME_DUPLICATE' } });
  });

  test('R10: completing the child keeps the parent command', async () => {
    const user = await owner('r10-complete');
    const parentId = await seedRoom(user.userId, { name: 'parent', type: 'main' });
    const childId = await seedChild(user.userId, parentId);
    await seedSetup(childId, parentId, user.userId);

    const cmdId = await t.mutation(api.savedCommands.createSavedCommand, {
      sessionId: user.sessionId,
      chatroomId: childId,
      command: { type: 'prompt', scope: 'chatroom', name: 'Kept', prompt: 'Hello' },
    });

    await t.mutation(api.chatrooms.complete, {
      sessionId: user.sessionId,
      chatroomId: childId,
    });

    const fromParent = await listFrom(parentId, user.sessionId);
    expect(fromParent.filter((c) => c._id === cmdId)).toHaveLength(1);
  });

  test('R10: deleting the child keeps the parent command', async () => {
    const user = await owner('r10-delete');
    const parentId = await seedRoom(user.userId, { name: 'parent', type: 'main' });
    const childId = await seedChild(user.userId, parentId);
    await seedSetup(childId, parentId, user.userId);

    const cmdId = await t.mutation(api.savedCommands.createSavedCommand, {
      sessionId: user.sessionId,
      chatroomId: childId,
      command: { type: 'prompt', scope: 'chatroom', name: 'Kept', prompt: 'Hello' },
    });

    const result = await t.mutation(api.chatrooms.deleteEphemeralChatroom, {
      sessionId: user.sessionId,
      chatroomId: childId,
    });
    expect(result).toEqual({ status: 'deleted' });

    const fromParent = await listFrom(parentId, user.sessionId);
    expect(fromParent.filter((c) => c._id === cmdId)).toHaveLength(1);
  });
});
