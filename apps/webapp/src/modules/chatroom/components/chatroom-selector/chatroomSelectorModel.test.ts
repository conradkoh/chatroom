import { describe, expect, it } from 'vitest';

import { favoritesExplainEmptyTab, filterChatrooms, splitFavorites } from './chatroomSelectorModel';
import type { ChatroomWithStatus } from '../../context/ChatroomListingContext';
import { MASKED_BRANCH } from '../ephemeral/ephemeralRowState';

import type { ChatroomStatus } from '@/domain/entities/chatroom-status';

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

  it('matches the shown resting label and never a masked remembered branch', () => {
    const open = makeChatroom({
      _id: 'c-open',
      name: 'Billing',
      branch: 'main',
      rememberedBranch: 'feat/invoices',
      defaultBranch: 'main',
    });
    expect(filterChatrooms([open], 'invoices', true)).toEqual([open]);
    const secret = { ...open, _id: 'c-secret', sensitive: true };
    expect(filterChatrooms([secret], 'invoices', true)).toEqual([]);
    expect(filterChatrooms([secret], MASKED_BRANCH, true)).toEqual([secret]);
    expect(filterChatrooms([secret], 'invoices', false)).toEqual([secret]);
  });

  it('does not match a room with an unknown branch', () => {
    const rooms = [makeChatroom({ _id: 'c1', name: 'Alpha' })];

    expect(filterChatrooms(rooms, 'invoices', true)).toEqual([]);
    expect(filterChatrooms(rooms, 'invoices', false)).toEqual([]);
  });
});

describe('splitFavorites', () => {
  it('returns the two lists and keeps the input order', () => {
    const rooms = [makeChatroom({ _id: 'a' }), makeChatroom({ _id: 'b', isFavorite: true })];
    expect(splitFavorites(rooms)).toEqual({
      favorites: [rooms[1]],
      nonFavorites: [rooms[0]],
    });
  });

  it('returns two empty lists for an empty input', () => {
    expect(splitFavorites([])).toEqual({ favorites: [], nonFavorites: [] });
  });
});

describe('favoritesExplainEmptyTab', () => {
  const statuses = new Map<string, ChatroomStatus>();
  const favorite = (id: string, status: 'active' | 'completed') =>
    makeChatroom({ _id: id, isFavorite: true, status });

  it('is false with no favorites', () => {
    expect(favoritesExplainEmptyTab([], statuses, 'current', '')).toBe(false);
    expect(favoritesExplainEmptyTab([], statuses, 'current', 'alpha')).toBe(false);
  });

  it('is true for a matching favorite on either tab while a search query is set', () => {
    expect(
      favoritesExplainEmptyTab([favorite('f', 'completed')], statuses, 'current', 'alpha')
    ).toBe(true);
    expect(favoritesExplainEmptyTab([favorite('f', 'active')], statuses, 'complete', 'alpha')).toBe(
      true
    );
  });

  it('matches the tab without a search query', () => {
    expect(favoritesExplainEmptyTab([favorite('f', 'active')], statuses, 'current', '')).toBe(true);
    expect(favoritesExplainEmptyTab([favorite('f', 'completed')], statuses, 'current', '')).toBe(
      false
    );
    expect(favoritesExplainEmptyTab([favorite('f', 'completed')], statuses, 'complete', '')).toBe(
      true
    );
  });

  it('does not treat a whitespace-only query as a search', () => {
    expect(favoritesExplainEmptyTab([favorite('f', 'completed')], statuses, 'current', '   ')).toBe(
      false
    );
  });
});
