import { describe, expect, it } from 'vitest';

import { filterChatrooms } from './chatroomSelectorModel';
import type { ChatroomWithStatus } from '../../context/ChatroomListingContext';
import { MASKED_BRANCH } from '../ephemeral/ephemeralRowState';

function makeChatroom(
  overrides: Partial<ChatroomWithStatus> & Pick<ChatroomWithStatus, '_id'>
): ChatroomWithStatus {
  return {
    _creationTime: 1,
    status: 'active',
    name: 'Alpha',
    teamId: 'team-1',
    teamName: 'Team',
    teamRoles: [],
    isFavorite: false,
    hasUnread: false,
    hasUnreadHandoff: false,
    sensitive: false,
    ...overrides,
  };
}

describe('filterChatrooms branch matching', () => {
  it('matches a non-sensitive branch name in both privacy modes', () => {
    const rooms = [makeChatroom({ _id: 'c1', name: 'Alpha', branch: 'feat/invoices' })];

    expect(filterChatrooms(rooms, 'invoices', true).map((room) => room._id)).toEqual(['c1']);
    expect(filterChatrooms(rooms, 'invoices', false).map((room) => room._id)).toEqual(['c1']);
  });

  it('matches detached HEAD for a non-sensitive room', () => {
    const rooms = [makeChatroom({ _id: 'c1', name: 'Alpha', branch: 'HEAD' })];

    expect(filterChatrooms(rooms, 'detached', true).map((room) => room._id)).toEqual(['c1']);
  });

  it('matches a sensitive branch only while privacy mode is off', () => {
    const rooms = [
      makeChatroom({ _id: 'c1', name: 'Alpha', branch: 'feat/invoices', sensitive: true }),
    ];

    expect(filterChatrooms(rooms, 'invoices', true)).toEqual([]);
    expect(filterChatrooms(rooms, 'invoices', false).map((room) => room._id)).toEqual(['c1']);
  });

  it('matches the mask text of a sensitive room while privacy mode is on', () => {
    const rooms = [
      makeChatroom({ _id: 'c1', name: 'Alpha', branch: 'feat/invoices', sensitive: true }),
    ];

    expect(filterChatrooms(rooms, MASKED_BRANCH, true).map((room) => room._id)).toEqual(['c1']);
    expect(filterChatrooms(rooms, MASKED_BRANCH, false)).toEqual([]);
  });

  it('still matches the display name of a sensitive room', () => {
    const rooms = [
      makeChatroom({ _id: 'c1', name: 'Alpha', branch: 'feat/invoices', sensitive: true }),
    ];

    expect(filterChatrooms(rooms, 'alpha', true).map((room) => room._id)).toEqual(['c1']);
  });

  it('does not match a room with an unknown branch', () => {
    const rooms = [makeChatroom({ _id: 'c1', name: 'Alpha' })];

    expect(filterChatrooms(rooms, 'invoices', true)).toEqual([]);
    expect(filterChatrooms(rooms, 'invoices', false)).toEqual([]);
  });
});
