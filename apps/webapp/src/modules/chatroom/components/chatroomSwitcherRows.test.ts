import type { ListedEphemeralChild } from '@workspace/backend/src/domain/usecase/chatroom/ephemeral-child';
import { describe, expect, it } from 'vitest';

import {
  buildChatroomSwitcherRows,
  filterChatroomsForSearch,
  getChatroomSwitcherKeywords,
  getEphemeralChildSwitcherName,
  isOpenableSwitcherChild,
} from './chatroomSwitcherRows';

import type { ChatroomWithStatus } from '@/modules/chatroom/context/ChatroomListingContext';

function makeChatroom(
  overrides: Partial<ChatroomWithStatus> & Pick<ChatroomWithStatus, '_id'>
): ChatroomWithStatus {
  return {
    _creationTime: Date.now(),
    status: 'active' as const,
    teamId: 'team-1',
    teamName: 'Team',
    teamRoles: [],
    isFavorite: false,
    hasUnread: false,
    hasUnreadHandoff: false,
    ...overrides,
  };
}

describe('getChatroomSwitcherKeywords', () => {
  it('returns display name plus team name when distinct', () => {
    const chatroom = makeChatroom({ _id: 'c1', name: 'Project Alpha', teamName: 'Acme' });
    expect(getChatroomSwitcherKeywords(chatroom)).toEqual(['Project Alpha', 'Acme']);
  });

  it('returns only display name when team name matches', () => {
    const chatroom = makeChatroom({ _id: 'c1', name: 'Project Alpha', teamName: 'Project Alpha' });
    expect(getChatroomSwitcherKeywords(chatroom)).toEqual(['Project Alpha']);
  });

  it('falls back to team name when chatroom has no name', () => {
    const chatroom = makeChatroom({ _id: 'c1', name: undefined, teamName: 'Acme' });
    expect(getChatroomSwitcherKeywords(chatroom)).toEqual(['Acme']);
  });
});

describe('filterChatroomsForSearch', () => {
  it('returns all chatrooms when search is empty', () => {
    const chatrooms = [
      makeChatroom({ _id: 'c1', name: 'Alpha' }),
      makeChatroom({ _id: 'c2', name: 'Beta' }),
    ];
    expect(filterChatroomsForSearch(chatrooms, '')).toHaveLength(2);
  });

  it('filters out non-matching chatrooms', () => {
    const chatrooms = [
      makeChatroom({ _id: 'c1', name: 'Alpha' }),
      makeChatroom({ _id: 'c2', name: 'Beta' }),
    ];
    expect(filterChatroomsForSearch(chatrooms, 'zzz')).toHaveLength(0);
  });

  it('ranks matches by score descending', () => {
    const chatrooms = [
      makeChatroom({ _id: 'c1', name: 'Alpha' }),
      makeChatroom({ _id: 'c2', name: 'Alpha Project' }),
    ];
    const result = filterChatroomsForSearch(chatrooms, 'alpha');
    expect(result.map((c) => c._id)).toEqual(['c1', 'c2']);
  });
});

describe('buildChatroomSwitcherRows', () => {
  it('adds a Chatrooms heading in browse mode', () => {
    const chatrooms = [makeChatroom({ _id: 'c1', name: 'Alpha' })];
    const rows = buildChatroomSwitcherRows(chatrooms, '');
    expect(rows[0]).toEqual({ type: 'heading', id: 'chatrooms', label: 'Chatrooms' });
    expect(rows[1]).toEqual({ type: 'item', id: 'c1', chatroom: chatrooms[0] });
  });

  it('hides the heading and returns ranked items in search mode', () => {
    const chatrooms = [
      makeChatroom({ _id: 'c1', name: 'Alpha' }),
      makeChatroom({ _id: 'c2', name: 'Alpha Project' }),
    ];
    const rows = buildChatroomSwitcherRows(chatrooms, 'alpha');
    expect(rows.every((row) => row.type === 'item')).toBe(true);
    expect(rows.map((row) => row.id)).toEqual(['c1', 'c2']);
  });

  it('returns no heading when search yields no matches', () => {
    const chatrooms = [makeChatroom({ _id: 'c1', name: 'Alpha' })];
    const rows = buildChatroomSwitcherRows(chatrooms, 'zzz');
    expect(rows).toHaveLength(0);
  });
});

function makeChild(
  chatroomId: string,
  parentChatroomId: string,
  overrides: Partial<ListedEphemeralChild> = {}
): ListedEphemeralChild {
  return {
    chatroomId: chatroomId as ListedEphemeralChild['chatroomId'],
    parentChatroomId: parentChatroomId as ListedEphemeralChild['parentChatroomId'],
    type: 'ephemeral',
    name: `${chatroomId} copy`,
    phase: 'ready',
    archived: false,
    hasUnread: false,
    missingParent: false,
    createdAt: 0,
    ...overrides,
  };
}

function rowsByParent(
  chatrooms: ChatroomWithStatus[],
  search: string,
  childrenByParentId: ReadonlyMap<string, readonly ListedEphemeralChild[]>
) {
  return buildChatroomSwitcherRows(chatrooms, search, childrenByParentId);
}

describe('buildChatroomSwitcherRows with ephemeral children', () => {
  it('adds child rows directly after their parent in browse mode', () => {
    const chatrooms = [
      makeChatroom({ _id: 'c1', name: 'Alpha' }),
      makeChatroom({ _id: 'c2', name: 'Beta' }),
    ];
    const rows = rowsByParent(
      chatrooms,
      '',
      new Map([
        ['c1', [makeChild('child-a', 'c1'), makeChild('child-b', 'c1')]],
        ['c2', [makeChild('child-c', 'c2')]],
      ])
    );

    expect(rows.map((row) => [row.type, row.id])).toEqual([
      ['heading', 'chatrooms'],
      ['item', 'c1'],
      ['child', 'child-a'],
      ['child', 'child-b'],
      ['item', 'c2'],
      ['child', 'child-c'],
    ]);
  });

  it('keeps the Chatrooms heading when only children exist under a parent', () => {
    const chatrooms = [makeChatroom({ _id: 'c1', name: 'Alpha' })];
    const rows = rowsByParent(chatrooms, '', new Map([['c1', [makeChild('child-a', 'c1')]]]));

    expect(rows[0]).toEqual({ type: 'heading', id: 'chatrooms', label: 'Chatrooms' });
    expect(rows).toHaveLength(3);
  });

  it('does not add a heading in search mode', () => {
    const chatrooms = [makeChatroom({ _id: 'c1', name: 'Alpha' })];
    const rows = rowsByParent(chatrooms, 'alpha', new Map([['c1', [makeChild('child-a', 'c1')]]]));

    expect(rows.some((row) => row.type === 'heading')).toBe(false);
  });

  it('matches a child name and keeps the parent row as the anchor', () => {
    const chatrooms = [
      makeChatroom({ _id: 'c1', name: 'Delta' }),
      makeChatroom({ _id: 'c2', name: 'Zulu' }),
    ];
    const rows = rowsByParent(
      chatrooms,
      'delta-2',
      new Map([
        [
          'c1',
          [
            makeChild('child-other', 'c1', { name: 'other' }),
            makeChild('child-2', 'c1', { name: 'delta-2' }),
          ],
        ],
      ])
    );

    expect(rows.map((row) => row.id)).toEqual(['c1', 'child-2']);
    expect(rows[0].type).toBe('item');
    expect(rows[1].type).toBe('child');
  });

  it('ranks a parent by its best child score', () => {
    const chatrooms = [
      makeChatroom({ _id: 'c1', name: 'Gamma' }),
      makeChatroom({ _id: 'c2', name: 'Delta' }),
    ];
    const rows = rowsByParent(
      chatrooms,
      'alpha',
      new Map([
        ['c1', [makeChild('child-weak', 'c1', { name: 'zzalpha' })]],
        ['c2', [makeChild('child-strong', 'c2', { name: 'alpha' })]],
      ])
    );

    expect(rows.map((row) => row.id)).toEqual(['c2', 'child-strong', 'c1', 'child-weak']);
  });

  it('omits preparing, starting, failed, deleting and delete-failed children', () => {
    const chatrooms = [makeChatroom({ _id: 'c1', name: 'Alpha' })];
    const rows = rowsByParent(
      chatrooms,
      '',
      new Map([
        [
          'c1',
          [
            makeChild('child-preparing', 'c1', { phase: 'preparing' }),
            makeChild('child-starting', 'c1', { phase: 'starting' }),
            makeChild('child-failed', 'c1', { phase: 'failed' }),
            makeChild('child-deleting', 'c1', { phase: 'deleting' }),
            makeChild('child-delete-failed', 'c1', { phase: 'delete-failed' }),
            makeChild('child-ready', 'c1'),
            makeChild('child-archived', 'c1', { archived: true }),
          ],
        ],
      ])
    );

    expect(rows.map((row) => row.id)).toEqual(['chatrooms', 'c1', 'child-ready', 'child-archived']);
  });

  it('omits a child whose parent is not in the input list', () => {
    const chatrooms = [makeChatroom({ _id: 'c1', name: 'Alpha' })];
    const rows = rowsByParent(
      chatrooms,
      '',
      new Map([['missing-parent', [makeChild('orphan', 'missing-parent')]]])
    );

    expect(rows.map((row) => row.id)).toEqual(['chatrooms', 'c1']);
  });

  it('returns an empty array for a query that matches neither a parent nor a child', () => {
    const chatrooms = [makeChatroom({ _id: 'c1', name: 'Alpha' })];
    const rows = rowsByParent(chatrooms, 'zzz', new Map([['c1', [makeChild('child-a', 'c1')]]]));

    expect(rows).toEqual([]);
  });
});

describe('ephemeral child switcher helpers', () => {
  it('uses the fallback name for an unnamed child', () => {
    expect(getEphemeralChildSwitcherName(makeChild('child-a', 'c1', { name: undefined }))).toBe(
      'Ephemeral chatroom'
    );
  });

  it('opens only a ready or archived child', () => {
    expect(isOpenableSwitcherChild(makeChild('child-a', 'c1'))).toBe(true);
    expect(isOpenableSwitcherChild(makeChild('child-a', 'c1', { archived: true }))).toBe(true);
    expect(isOpenableSwitcherChild(makeChild('child-a', 'c1', { phase: 'failed' }))).toBe(false);
  });
});
