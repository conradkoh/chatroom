import { describe, expect, it } from 'vitest';

import {
  buildChatroomSwitcherRows,
  getChatroomSwitcherKeywords,
  getEphemeralChildSwitcherName,
} from './chatroomSwitcherRows';

import type {
  ChatroomWithStatus,
  ListedEphemeralChild,
} from '@/modules/chatroom/context/ChatroomListingContext';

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

describe('buildChatroomSwitcherRows', () => {
  it('adds a Chatrooms heading in browse mode', () => {
    const chatrooms = [makeChatroom({ _id: 'c1', name: 'Alpha' })];
    const rows = buildChatroomSwitcherRows(chatrooms, '');
    expect(rows[0]).toEqual({ type: 'heading', id: 'chatrooms', label: 'Chatrooms' });
    expect(rows[1]).toEqual({ type: 'item', id: 'c1', chatroom: chatrooms[0] });
  });

  it('returns all chatrooms when search is empty', () => {
    const chatrooms = [
      makeChatroom({ _id: 'c1', name: 'Alpha' }),
      makeChatroom({ _id: 'c2', name: 'Beta' }),
    ];
    const rows = buildChatroomSwitcherRows(chatrooms, '');
    expect(rows.map((row) => row.id)).toEqual(['chatrooms', 'c1', 'c2']);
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

  it('filters out non-matching chatrooms and returns no heading', () => {
    const chatrooms = [
      makeChatroom({ _id: 'c1', name: 'Alpha' }),
      makeChatroom({ _id: 'c2', name: 'Beta' }),
    ];
    const rows = buildChatroomSwitcherRows(chatrooms, 'zzz');
    expect(rows).toEqual([]);
  });

  it('matches a hyphenated chatroom name with a multi-word query', () => {
    const chatrooms = [makeChatroom({ _id: 'c1', name: 'dh-adtech-cli' })];
    const rows = buildChatroomSwitcherRows(chatrooms, 'adtech cli');
    expect(rows.map((row) => row.id)).toEqual(['c1']);
  });

  it('matches a hyphenated chatroom name with reversed tokens and multiple spaces', () => {
    const chatrooms = [makeChatroom({ _id: 'c1', name: 'dh-adtech-cli' })];
    expect(buildChatroomSwitcherRows(chatrooms, 'cli adtech').map((row) => row.id)).toEqual(['c1']);
    expect(buildChatroomSwitcherRows(chatrooms, 'adtech   cli').map((row) => row.id)).toEqual([
      'c1',
    ]);
  });

  it('filters out a chatroom when one query token does not match', () => {
    const chatrooms = [makeChatroom({ _id: 'c1', name: 'dh-adtech-cli' })];
    expect(buildChatroomSwitcherRows(chatrooms, 'adtech xyz')).toEqual([]);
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

  it('lists preparing, starting, failed and ready children in query order and omits deleting, delete-failed and archived children', () => {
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

    expect(rows.map((row) => row.id)).toEqual([
      'chatrooms',
      'c1',
      'child-preparing',
      'child-starting',
      'child-failed',
      'child-ready',
    ]);
  });

  it('matches a query on a preparing child and keeps the parent row as the anchor', () => {
    const chatrooms = [makeChatroom({ _id: 'c1', name: 'Alpha' })];
    const rows = rowsByParent(
      chatrooms,
      'preparing-only',
      new Map([
        [
          'c1',
          [
            makeChild('child-ready', 'c1', { name: 'other' }),
            makeChild('child-preparing', 'c1', { name: 'preparing-only', phase: 'preparing' }),
          ],
        ],
      ])
    );

    expect(rows.map((row) => row.id)).toEqual(['c1', 'child-preparing']);
    expect(rows[0]?.type).toBe('item');
    expect(rows[1]?.type).toBe('child');
  });

  it('keeps deleting and delete-failed children out of search results when the parent matches', () => {
    const chatrooms = [makeChatroom({ _id: 'c1', name: 'Alpha' })];
    const rows = rowsByParent(
      chatrooms,
      'alpha',
      new Map([
        [
          'c1',
          [
            makeChild('child-starting', 'c1', { name: 'alpha starting', phase: 'starting' }),
            makeChild('child-deleting', 'c1', { name: 'alpha deleting', phase: 'deleting' }),
            makeChild('child-delete-failed', 'c1', {
              name: 'alpha delete failed',
              phase: 'delete-failed',
            }),
          ],
        ],
      ])
    );

    expect(rows.map((row) => row.id)).toEqual(['c1', 'child-starting']);
  });

  it('omits archived children in browse mode and for failed cleanup', () => {
    const chatrooms = [makeChatroom({ _id: 'c1', name: 'Alpha' })];
    const rows = rowsByParent(
      chatrooms,
      '',
      new Map([
        [
          'c1',
          [
            makeChild('child-archived', 'c1', { archived: true }),
            makeChild('child-archived-failed', 'c1', {
              archived: true,
              cleanupState: 'failed',
              deleteError: 'host-offline',
            }),
            makeChild('child-ready', 'c1'),
          ],
        ],
      ])
    );

    expect(rows.map((row) => row.id)).toEqual(['chatrooms', 'c1', 'child-ready']);
  });

  it('keeps an archived child out of search results when the parent matches', () => {
    const chatrooms = [makeChatroom({ _id: 'c1', name: 'Alpha' })];
    const rows = rowsByParent(
      chatrooms,
      'alpha',
      new Map([
        [
          'c1',
          [
            makeChild('child-ready', 'c1', { name: 'alpha work' }),
            makeChild('child-archived', 'c1', {
              name: 'alpha archived',
              archived: true,
              cleanupState: 'failed',
            }),
          ],
        ],
      ])
    );

    expect(rows.map((row) => row.id)).toEqual(['c1', 'child-ready']);
  });

  it('returns no parent row when a search matches only an archived child', () => {
    const chatrooms = [makeChatroom({ _id: 'c1', name: 'Alpha' })];
    const rows = rowsByParent(
      chatrooms,
      'archived-only',
      new Map([
        [
          'c1',
          [
            makeChild('child-archived', 'c1', {
              name: 'archived-only',
              archived: true,
              cleanupState: 'failed',
            }),
          ],
        ],
      ])
    );

    expect(rows).toEqual([]);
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

describe('getEphemeralChildSwitcherName', () => {
  it('uses the fallback name for an unnamed child', () => {
    expect(getEphemeralChildSwitcherName(makeChild('child-a', 'c1', { name: undefined }))).toBe(
      'Ephemeral chatroom'
    );
  });
});
