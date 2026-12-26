/**
 * Pure unit proof for the apply-to-machine source digest and owned-main predicate.
 *
 * The handler proof lives in `convex/applyToMachine.spec.ts`. Both helpers are
 * pure, so the staleness and ownership contracts are pinned without a database.
 */

import { describe, expect, test } from 'vitest';

import { applyToMachineSourceDigest, isOwnedActiveMainRoom } from './apply-to-machine';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';

type RoomRow = Doc<'chatroom_rooms'>;

function roomRow(fields: {
  ownerId: string;
  status?: RoomRow['status'];
  type?: RoomRow['type'];
  parentChatroomId?: string;
}): RoomRow {
  return {
    _id: 'room-row' as Id<'chatroom_rooms'>,
    _creationTime: 0,
    status: fields.status ?? 'active',
    ownerId: fields.ownerId as Id<'users'>,
    ...(fields.type === undefined ? {} : { type: fields.type }),
    ...(fields.parentChatroomId === undefined
      ? {}
      : { parentChatroomId: fields.parentChatroomId as Id<'chatroom_rooms'> }),
  };
}

const owner = 'user-owner' as Id<'users'>;
const otherUser = 'user-other' as Id<'users'>;

const base = {
  chatroomId: 'chatroom-source',
  workspaceId: 'workspace-source',
  machineId: 'machine-source',
  team: { teamStructureId: 'trio@1', updatedAt: 100 },
  entries: [
    { role: 'coordinator', agentHarness: 'opencode-sdk', model: 'openai/gpt-4' },
    { role: 'builder', agentHarness: 'codex-sdk', model: 'gpt-5' },
  ],
};

describe('apply to machine source digest', () => {
  test('is 64 lowercase hex characters', async () => {
    expect(await applyToMachineSourceDigest(base)).toMatch(/^[0-9a-f]{64}$/);
  });

  test('is stable across model surrounding whitespace', async () => {
    const trimmed = await applyToMachineSourceDigest(base);
    const padded = await applyToMachineSourceDigest({
      ...base,
      entries: [
        { ...base.entries[0]!, model: '  openai/gpt-4  ' },
        { ...base.entries[1]!, model: '\tgpt-5\n' },
      ],
    });
    expect(padded).toBe(trimmed);
  });

  test('changes when any source field changes', async () => {
    const digest = await applyToMachineSourceDigest(base);
    const variants = [
      { ...base, chatroomId: 'chatroom-other' },
      { ...base, workspaceId: 'workspace-other' },
      { ...base, machineId: 'machine-other' },
      { ...base, team: { teamStructureId: 'duo@1', updatedAt: 100 } },
      { ...base, team: { teamStructureId: 'trio@1', updatedAt: 101 } },
      {
        ...base,
        entries: [{ ...base.entries[0]!, role: 'reviewer' }, base.entries[1]!],
      },
      {
        ...base,
        entries: [{ ...base.entries[0]!, agentHarness: 'codex-sdk' }, base.entries[1]!],
      },
      {
        ...base,
        entries: [{ ...base.entries[0]!, model: 'anthropic/claude' }, base.entries[1]!],
      },
      { ...base, entries: [...base.entries].reverse() },
    ];
    for (const variant of variants) {
      expect(await applyToMachineSourceDigest(variant)).not.toBe(digest);
    }
  });
});

describe('isOwnedActiveMainRoom', () => {
  test('accepts an owned active main room', () => {
    expect(isOwnedActiveMainRoom(roomRow({ ownerId: owner, type: 'main' }), owner)).toBe(true);
  });

  test('accepts an owned active legacy room with no type', () => {
    expect(isOwnedActiveMainRoom(roomRow({ ownerId: owner }), owner)).toBe(true);
  });

  test('rejects a completed main room', () => {
    expect(
      isOwnedActiveMainRoom(roomRow({ ownerId: owner, status: 'completed', type: 'main' }), owner)
    ).toBe(false);
  });

  test('rejects an ephemeral child', () => {
    expect(
      isOwnedActiveMainRoom(
        roomRow({ ownerId: owner, type: 'ephemeral', parentChatroomId: 'main-room' }),
        owner
      )
    ).toBe(false);
  });

  test('rejects a main room owned by another user', () => {
    expect(isOwnedActiveMainRoom(roomRow({ ownerId: otherUser, type: 'main' }), owner)).toBe(false);
  });
});
