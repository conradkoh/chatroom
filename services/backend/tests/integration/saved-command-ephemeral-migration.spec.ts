/**
 * Migration: moveEphemeralSavedCommandsToMainParent
 *
 * Moves chatroom-scoped saved commands stored against an ephemeral chatroom to
 * its main parent. Rows with a missing parent, a non-main parent or a colliding
 * name stay untouched, and a second run patches zero rows.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { api, internal } from '../../convex/_generated/api';
import type { Doc, Id } from '../../convex/_generated/dataModel';
import { t } from '../../test.setup';
import { createTestSession } from '../helpers/integration';

const FIXED_NOW = 1_700_000_000_000;

type ChatroomId = Id<'chatroom_rooms'>;

/** Force a fresh pass so each test exercises migrateOne for the rows it seeds. */
async function runMigration() {
  return await t.mutation(internal.migrations.moveEphemeralSavedCommandsToMainParent, {
    cursor: null,
    batchSize: 100,
    reset: true,
  });
}

async function setupUser(suffix: string): Promise<{ sessionId: SessionId; userId: Id<'users'> }> {
  const { sessionId, userId } = await createTestSession(`migrate-saved-cmds-${suffix}`);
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

async function allCommandIds(): Promise<
  { id: Id<'chatroom_savedCommands'>; chatroomId?: ChatroomId }[]
> {
  const rows = await t.run((ctx) => ctx.db.query('chatroom_savedCommands').collect());
  return rows
    .map((row) => ({ id: row._id, chatroomId: row.chatroomId }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

describe('migration: moveEphemeralSavedCommandsToMainParent', () => {
  test('moves a chatroom-scoped row from an ephemeral child to the main parent', async () => {
    const { userId } = await setupUser('move');
    const parentId = await seedRoom(userId, { name: 'parent', type: 'main' });
    const childId = await seedChild(userId, parentId);
    const commandId = await seedCommand({ chatroomId: childId, name: 'Mine' });
    const userCommandId = await seedCommand({ ownerId: userId, name: 'User row' });

    await runMigration();

    expect((await readCommand(commandId))?.chatroomId).toBe(parentId);
    const userCommand = await readCommand(userCommandId);
    expect(userCommand?.scope).toBe('user');
    expect(userCommand?.ownerId).toBe(userId);
    expect(userCommand?.chatroomId).toBeUndefined();
  });

  test('leaves a row untouched when the parent row is missing', async () => {
    const { userId } = await setupUser('missing-parent');
    const parentId = await seedRoom(userId, { name: 'parent', type: 'main' });
    const childId = await seedChild(userId, parentId);
    const commandId = await seedCommand({ chatroomId: childId, name: 'Orphan' });
    await t.run((ctx) => ctx.db.delete('chatroom_rooms', parentId));

    await runMigration();

    expect((await readCommand(commandId))?.chatroomId).toBe(childId);
  });

  test('leaves a row untouched when the parent row is not main', async () => {
    const { userId } = await setupUser('non-main-parent');
    const rootId = await seedRoom(userId, { name: 'root', type: 'main' });
    const childId = await seedChild(userId, rootId, 'child');
    const nestedId = await seedChild(userId, childId, 'nested');
    const commandId = await seedCommand({ chatroomId: nestedId, name: 'Nested' });

    await runMigration();

    expect((await readCommand(commandId))?.chatroomId).toBe(nestedId);
  });

  test('leaves a row untouched when the parent holds the same name case-insensitively', async () => {
    const { userId } = await setupUser('name-collision');
    const parentId = await seedRoom(userId, { name: 'parent', type: 'main' });
    const childId = await seedChild(userId, parentId);
    const parentCommandId = await seedCommand({ chatroomId: parentId, name: 'Foo' });
    const childCommandId = await seedCommand({ chatroomId: childId, name: 'foo' });

    await runMigration();

    expect((await readCommand(parentCommandId))?.chatroomId).toBe(parentId);
    expect((await readCommand(childCommandId))?.chatroomId).toBe(childId);
  });

  test('two child rows with the same name move at most one', async () => {
    const { userId } = await setupUser('child-collision');
    const parentId = await seedRoom(userId, { name: 'parent', type: 'main' });
    const childId = await seedChild(userId, parentId);
    const firstId = await seedCommand({ chatroomId: childId, name: 'Dup' });
    const secondId = await seedCommand({ chatroomId: childId, name: 'Dup' });

    await runMigration();

    const locations = [
      (await readCommand(firstId))?.chatroomId,
      (await readCommand(secondId))?.chatroomId,
    ];
    expect(locations.filter((id) => id === parentId)).toHaveLength(1);
    expect(locations.filter((id) => id === childId)).toHaveLength(1);
  });

  test('a second run is a no-op', async () => {
    const { userId } = await setupUser('idempotent');
    const parentId = await seedRoom(userId, { name: 'parent', type: 'main' });
    const childId = await seedChild(userId, parentId);
    await seedCommand({ chatroomId: childId, name: 'One' });
    await seedCommand({ chatroomId: childId, name: 'Two' });
    await seedCommand({ chatroomId: parentId, name: 'Stay' });

    await runMigration();
    const afterFirstRun = await allCommandIds();

    await runMigration();

    expect(await allCommandIds()).toEqual(afterFirstRun);
  });

  test('rows on a main room and on a room with no type stay unchanged', async () => {
    const { userId } = await setupUser('main-rooms');
    const mainId = await seedRoom(userId, { name: 'main', type: 'main' });
    const legacyId = await seedRoom(userId, { name: 'legacy' });
    const mainCommandId = await seedCommand({ chatroomId: mainId, name: 'Main row' });
    const legacyCommandId = await seedCommand({ chatroomId: legacyId, name: 'Legacy row' });

    await runMigration();

    expect((await readCommand(mainCommandId))?.chatroomId).toBe(mainId);
    expect((await readCommand(legacyCommandId))?.chatroomId).toBe(legacyId);
  });

  test('end-to-end: create, list, edit and delete from a child, then run the migration twice', async () => {
    const { sessionId, userId } = await setupUser('end-to-end');
    const parentId = await seedRoom(userId, { name: 'parent', type: 'main' });
    const childId = await seedChild(userId, parentId);

    const commandId = await t.mutation(api.savedCommands.createSavedCommand, {
      sessionId,
      chatroomId: childId,
      command: { type: 'prompt', scope: 'chatroom', name: 'Shared', prompt: 'Hello' },
    });
    expect((await readCommand(commandId))?.chatroomId).toBe(parentId);

    const fromParent = await t.query(api.savedCommands.listSavedCommands, {
      sessionId,
      chatroomId: parentId,
    });
    const fromChild = await t.query(api.savedCommands.listSavedCommands, {
      sessionId,
      chatroomId: childId,
    });
    expect(fromParent.map((c) => c._id)).toEqual([commandId]);
    expect(fromChild.map((c) => c._id)).toEqual([commandId]);

    await t.mutation(api.savedCommands.updateSavedCommand, {
      sessionId,
      commandId,
      name: 'Renamed',
      command: { type: 'prompt', prompt: 'Updated' },
    });
    expect(await readCommand(commandId)).toMatchObject({
      name: 'Renamed',
      prompt: 'Updated',
      chatroomId: parentId,
    });

    await t.mutation(api.savedCommands.deleteSavedCommand, { sessionId, commandId });
    expect(await readCommand(commandId)).toBeNull();

    const legacyId = await seedCommand({ chatroomId: childId, name: 'Legacy' });
    await runMigration();
    expect((await readCommand(legacyId))?.chatroomId).toBe(parentId);
    const afterFirstRun = await allCommandIds();

    await runMigration();
    expect(await allCommandIds()).toEqual(afterFirstRun);
  });
});
