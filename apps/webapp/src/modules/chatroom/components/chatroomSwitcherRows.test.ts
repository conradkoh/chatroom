import {
  deriveChatroomState,
  isChatroomStopAvailable,
} from '@workspace/shared/domain/chatroom-activity-status';
import { describe, expect, it } from 'vitest';

import {
  buildChatroomSwitcherRows,
  CHATROOM_SWITCHER_BRANCH_ROW_HEIGHT,
  CHATROOM_SWITCHER_ITEM_ROW_HEIGHT,
  getChatroomSwitcherChildRowHeight,
  getChatroomSwitcherItemRowHeight,
  getChatroomSwitcherKeywords,
  getEphemeralChildSwitcherName,
  getOnlineChatroomIds,
  sortChatroomSwitcherChatrooms,
} from './chatroomSwitcherRows';
import { MASKED_BRANCH } from './ephemeral/ephemeralRowState';

import type { ChatroomStatus } from '@/domain/entities/chatroom-status';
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
    sensitive: false,
    ...overrides,
  };
}

const ACTIVITY_BY_STATE: Record<ChatroomStatus['state'], ChatroomStatus['activityStatus']> = {
  active: 'working',
  attention: 'transitioning',
  offline: 'idle',
  completed: 'completed',
};

function makeStatus(chatroomId: string, state: ChatroomStatus['state']): ChatroomStatus {
  const activityStatus = ACTIVITY_BY_STATE[state];
  return {
    chatroomId,
    activityStatus,
    state: deriveChatroomState(activityStatus),
    remoteAgentStatus: 'none',
    canStop: isChatroomStopAvailable(activityStatus),
  };
}

describe('getOnlineChatroomIds', () => {
  const chatrooms = [
    makeChatroom({ _id: 'c-active' }),
    makeChatroom({ _id: 'c-attention' }),
    makeChatroom({ _id: 'c-offline' }),
    makeChatroom({ _id: 'c-completed' }),
    makeChatroom({ _id: 'c-missing' }),
    makeChatroom({ _id: 'c-ephemeral-parent' }),
  ];
  const statuses = new Map([
    ['c-active', makeStatus('c-active', 'active')],
    ['c-attention', makeStatus('c-attention', 'attention')],
    ['c-offline', makeStatus('c-offline', 'offline')],
    ['c-completed', makeStatus('c-completed', 'completed')],
    ['c-ephemeral-parent', makeStatus('c-ephemeral-parent', 'offline')],
  ]);

  it('includes chatrooms whose own state is active or attention', () => {
    expect([...getOnlineChatroomIds(chatrooms, statuses)]).toEqual(['c-active', 'c-attention']);
  });

  it('includes a chatroom in activeEphemeralParentIds even when its own state is offline', () => {
    const onlineIds = getOnlineChatroomIds(chatrooms, statuses, new Set(['c-ephemeral-parent']));

    expect([...onlineIds]).toEqual(['c-active', 'c-attention', 'c-ephemeral-parent']);
  });

  it('excludes offline, completed and unprojected chatrooms', () => {
    const onlineIds = getOnlineChatroomIds(chatrooms, statuses);

    expect(onlineIds.has('c-offline')).toBe(false);
    expect(onlineIds.has('c-completed')).toBe(false);
    expect(onlineIds.has('c-missing')).toBe(false);
  });
});

describe('sortChatroomSwitcherChatrooms', () => {
  const chatrooms = [
    makeChatroom({ _id: 'offline-a', name: 'Offline A' }),
    makeChatroom({ _id: 'online-a', name: 'Online A' }),
    makeChatroom({ _id: 'offline-b', name: 'Offline B' }),
    makeChatroom({ _id: 'online-b', name: 'Online B' }),
  ];

  it('orders online chatrooms before offline chatrooms and keeps relative order in each group', () => {
    const sorted = sortChatroomSwitcherChatrooms(
      chatrooms,
      null,
      new Set(['online-a', 'online-b'])
    );

    expect(sorted.map((chatroom) => chatroom._id)).toEqual([
      'online-a',
      'online-b',
      'offline-a',
      'offline-b',
    ]);
  });

  it('keeps the current chatroom first even when it is offline', () => {
    const sorted = sortChatroomSwitcherChatrooms(chatrooms, 'offline-b', new Set(['online-a']));

    expect(sorted.map((chatroom) => chatroom._id)).toEqual([
      'offline-b',
      'online-a',
      'offline-a',
      'online-b',
    ]);
  });

  it('lists the current chatroom once when it is also online', () => {
    const sorted = sortChatroomSwitcherChatrooms(
      chatrooms,
      'online-b',
      new Set(['online-a', 'online-b'])
    );

    expect(sorted.map((chatroom) => chatroom._id)).toEqual([
      'online-b',
      'online-a',
      'offline-a',
      'offline-b',
    ]);
  });

  it('keeps the input order when no chatroom is online', () => {
    const sorted = sortChatroomSwitcherChatrooms(chatrooms, null, new Set());

    expect(sorted.map((chatroom) => chatroom._id)).toEqual([
      'offline-a',
      'online-a',
      'offline-b',
      'online-b',
    ]);
  });

  it('ignores a current id that is not in the list', () => {
    const sorted = sortChatroomSwitcherChatrooms(chatrooms, 'missing', new Set(['online-b']));

    expect(sorted.map((chatroom) => chatroom._id)).toEqual([
      'online-b',
      'offline-a',
      'online-a',
      'offline-b',
    ]);
  });
});

describe('getChatroomSwitcherKeywords', () => {
  it('returns display name plus team name when distinct', () => {
    const chatroom = makeChatroom({ _id: 'c1', name: 'Project Alpha', teamName: 'Acme' });
    expect(getChatroomSwitcherKeywords(chatroom, false)).toEqual(['Project Alpha', 'Acme']);
  });

  it('returns only display name when team name matches', () => {
    const chatroom = makeChatroom({ _id: 'c1', name: 'Project Alpha', teamName: 'Project Alpha' });
    expect(getChatroomSwitcherKeywords(chatroom, false)).toEqual(['Project Alpha']);
  });

  it('falls back to team name when chatroom has no name', () => {
    const chatroom = makeChatroom({ _id: 'c1', name: undefined, teamName: 'Acme' });
    expect(getChatroomSwitcherKeywords(chatroom, false)).toEqual(['Acme']);
  });

  it('appends the branch of a non-sensitive room', () => {
    const chatroom = makeChatroom({
      _id: 'c1',
      name: 'Project Alpha',
      teamName: 'Team',
      branch: 'feat/invoices',
      sensitive: false,
    });
    expect(getChatroomSwitcherKeywords(chatroom, true)).toEqual([
      'Project Alpha',
      'Team',
      'feat/invoices',
    ]);
  });

  it('appends detached HEAD for a raw HEAD branch', () => {
    const chatroom = makeChatroom({
      _id: 'c1',
      name: 'Project Alpha',
      teamName: 'Project Alpha',
      branch: 'HEAD',
    });
    expect(getChatroomSwitcherKeywords(chatroom, true)).toEqual(['Project Alpha', 'detached HEAD']);
  });

  it('appends the mask of a sensitive room while privacy mode is on', () => {
    const chatroom = makeChatroom({
      _id: 'c1',
      name: 'Project Alpha',
      teamName: 'Project Alpha',
      branch: 'feat/invoices',
      sensitive: true,
    });
    expect(getChatroomSwitcherKeywords(chatroom, true)).toEqual(['Project Alpha', MASKED_BRANCH]);
  });

  it('appends the real branch of a sensitive room while privacy mode is off', () => {
    const chatroom = makeChatroom({
      _id: 'c1',
      name: 'Project Alpha',
      teamName: 'Project Alpha',
      branch: 'feat/invoices',
      sensitive: true,
    });
    expect(getChatroomSwitcherKeywords(chatroom, false)).toEqual([
      'Project Alpha',
      'feat/invoices',
    ]);
  });

  it('omits an unknown branch', () => {
    const chatroom = makeChatroom({
      _id: 'c1',
      name: 'Project Alpha',
      teamName: 'Project Alpha',
      branch: '   ',
    });
    expect(getChatroomSwitcherKeywords(chatroom, true)).toEqual(['Project Alpha']);
    expect(getChatroomSwitcherKeywords(chatroom, false)).toEqual(['Project Alpha']);
  });

  it('adds the resting label with its previous clause as one keyword', () => {
    const room = makeChatroom({
      _id: 'c-rested',
      branch: 'main',
      rememberedBranch: 'feat/invoices',
      defaultBranch: 'main',
    });
    expect(getChatroomSwitcherItemRowHeight(room)).toBe(CHATROOM_SWITCHER_BRANCH_ROW_HEIGHT);
    expect(getChatroomSwitcherKeywords(room, false)).toContain('main (previously: feat/invoices)');
  });

  it('never adds a remembered branch to masked keywords', () => {
    const room = makeChatroom({
      _id: 'c-secret',
      branch: 'main',
      rememberedBranch: 'feat/invoices',
      defaultBranch: 'main',
      sensitive: true,
    });
    const keywords = getChatroomSwitcherKeywords(room, true);
    expect(keywords).toContain(MASKED_BRANCH);
    expect(keywords.join(' ')).not.toContain('feat/invoices');
    expect(keywords.join(' ')).not.toContain('previously');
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

  it('ranks matching online chatrooms before matching offline chatrooms even with a lower score', () => {
    const chatrooms = [
      makeChatroom({ _id: 'c-offline', name: 'Alpha' }),
      makeChatroom({ _id: 'c-online', name: 'Alpha Project' }),
    ];

    const rows = buildChatroomSwitcherRows(chatrooms, 'alpha', new Map(), new Set(['c-online']));

    expect(rows.map((row) => row.id)).toEqual(['c-online', 'c-offline']);
  });

  it('keeps fuzzy score order inside the online and offline groups', () => {
    const chatrooms = [
      makeChatroom({ _id: 'offline-exact', name: 'Alpha' }),
      makeChatroom({ _id: 'online-weak', name: 'Alpha Project' }),
      makeChatroom({ _id: 'online-exact', name: 'Alpha' }),
      makeChatroom({ _id: 'offline-weak', name: 'Alpha Project' }),
    ];

    const rows = buildChatroomSwitcherRows(
      chatrooms,
      'alpha',
      new Map(),
      new Set(['online-weak', 'online-exact'])
    );

    expect(rows.map((row) => row.id)).toEqual([
      'online-exact',
      'online-weak',
      'offline-exact',
      'offline-weak',
    ]);
  });

  it('keeps input order for equal scores within the online group', () => {
    const chatrooms = [
      makeChatroom({ _id: 'online-a', name: 'Alpha' }),
      makeChatroom({ _id: 'online-b', name: 'Alpha' }),
      makeChatroom({ _id: 'offline-a', name: 'Alpha' }),
    ];

    const rows = buildChatroomSwitcherRows(
      chatrooms,
      'alpha',
      new Map(),
      new Set(['online-a', 'online-b'])
    );

    expect(rows.map((row) => row.id)).toEqual(['online-a', 'online-b', 'offline-a']);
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
  const completed = overrides.completed ?? false;
  return {
    chatroomId: chatroomId as ListedEphemeralChild['chatroomId'],
    parentChatroomId: parentChatroomId as ListedEphemeralChild['parentChatroomId'],
    type: 'ephemeral',
    name: `${chatroomId} copy`,
    phase: 'ready',
    completed,
    archived: completed,
    hasUnread: false,
    sensitive: false,
    effectiveSensitive: false,
    missingParent: false,
    createdAt: 0,
    ...overrides,
  };
}

function rowsByParent(
  chatrooms: ChatroomWithStatus[],
  search: string,
  childrenByParentId: ReadonlyMap<string, readonly ListedEphemeralChild[]>,
  privacyModeActive = false
) {
  return buildChatroomSwitcherRows(
    chatrooms,
    search,
    childrenByParentId,
    undefined,
    privacyModeActive
  );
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

  it('matches a child name and omits the non-matching parent row', () => {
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

    expect(rows.map((row) => row.id)).toEqual(['child-2']);
    expect(rows[0].type).toBe('child');
  });

  it('keeps the parent row and omits a non-matching child when only the parent matches', () => {
    const chatrooms = [makeChatroom({ _id: 'c1', name: 'Alpha' })];
    const rows = rowsByParent(
      chatrooms,
      'alpha',
      new Map([['c1', [makeChild('child-a', 'c1', { name: 'other' })]]])
    );

    expect(rows.map((row) => row.id)).toEqual(['c1']);
    expect(rows[0].type).toBe('item');
  });

  it('decides parent visibility per group in one search', () => {
    const chatrooms = [
      makeChatroom({ _id: 'c1', name: 'Alpha' }),
      makeChatroom({ _id: 'c2', name: 'Gamma' }),
    ];
    const rows = rowsByParent(
      chatrooms,
      'alpha',
      new Map([
        ['c1', [makeChild('child-a', 'c1', { name: 'other' })]],
        ['c2', [makeChild('child-b', 'c2', { name: 'alpha child' })]],
      ])
    );

    // Group ranking is covered by the ranking test below. This test pins the
    // per-group decision: matching parent stays, non-matching parent goes.
    expect(rows.map((row) => row.id).sort()).toEqual(['c1', 'child-b']);
    expect(rows.find((row) => row.id === 'c1')?.type).toBe('item');
    expect(rows.find((row) => row.id === 'child-b')?.type).toBe('child');
  });

  it('ranks groups by their best child score and omits non-matching parents', () => {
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

    expect(rows.map((row) => row.id)).toEqual(['child-strong', 'child-weak']);
  });

  it('lists preparing, starting, failed and ready children in query order and omits deleting, delete-failed and completed children', () => {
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
            makeChild('child-completed', 'c1', { completed: true }),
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

  it('matches a query on a preparing child and omits the non-matching parent row', () => {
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

    expect(rows.map((row) => row.id)).toEqual(['child-preparing']);
    expect(rows[0]?.type).toBe('child');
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

  it('omits completed children in browse mode and for failed cleanup', () => {
    const chatrooms = [makeChatroom({ _id: 'c1', name: 'Alpha' })];
    const rows = rowsByParent(
      chatrooms,
      '',
      new Map([
        [
          'c1',
          [
            makeChild('child-completed', 'c1', { completed: true }),
            makeChild('child-completed-failed', 'c1', {
              completed: true,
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

  it('keeps a completed child out of search results when the parent matches', () => {
    const chatrooms = [makeChatroom({ _id: 'c1', name: 'Alpha' })];
    const rows = rowsByParent(
      chatrooms,
      'alpha',
      new Map([
        [
          'c1',
          [
            makeChild('child-ready', 'c1', { name: 'alpha work' }),
            makeChild('child-completed', 'c1', {
              name: 'alpha completed',
              completed: true,
              cleanupState: 'failed',
            }),
          ],
        ],
      ])
    );

    expect(rows.map((row) => row.id)).toEqual(['c1', 'child-ready']);
  });

  it('returns no parent row when a search matches only a completed child', () => {
    const chatrooms = [makeChatroom({ _id: 'c1', name: 'Alpha' })];
    const rows = rowsByParent(
      chatrooms,
      'completed-only',
      new Map([
        [
          'c1',
          [
            makeChild('child-completed', 'c1', {
              name: 'completed-only',
              completed: true,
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

describe('buildChatroomSwitcherRows branch search', () => {
  const chatrooms = [makeChatroom({ _id: 'c1', name: 'Delta' })];

  function rowsForChild(
    overrides: Partial<ListedEphemeralChild>,
    search: string,
    privacyModeActive = false
  ) {
    return rowsByParent(
      chatrooms,
      search,
      new Map([['c1', [makeChild('child-a', 'c1', { name: 'copy', ...overrides })]]]),
      privacyModeActive
    );
  }

  it('matches a child by its displayed branch and omits the non-matching parent row', () => {
    const rows = rowsForChild({ branch: 'feat/invoices' }, 'invoices');

    expect(rows.map((row) => row.id)).toEqual(['child-a']);
    expect(rows[0]?.type).toBe('child');
  });

  it('keeps only the child whose branch matches and omits the non-matching parent row', () => {
    const rows = rowsByParent(
      chatrooms,
      'invoices',
      new Map([
        [
          'c1',
          [
            makeChild('child-invoices', 'c1', { name: 'copy one', branch: 'feat/invoices' }),
            makeChild('child-login', 'c1', { name: 'copy two', branch: 'fix/login' }),
          ],
        ],
      ])
    );

    expect(rows.map((row) => row.id)).toEqual(['child-invoices']);
  });

  it('matches a partial branch query', () => {
    expect(rowsForChild({ branch: 'feat/invoices' }, 'invo').map((row) => row.id)).toEqual([
      'child-a',
    ]);
  });

  it('matches a non-sensitive child by its real branch while privacy mode is on', () => {
    expect(
      rowsForChild({ branch: 'feat/invoices', effectiveSensitive: false }, 'invoices', true).map(
        (row) => row.id
      )
    ).toEqual(['child-a']);
  });

  it('does not match a sensitive child by its real branch while privacy mode is on', () => {
    expect(
      rowsForChild({ branch: 'feat/invoices', effectiveSensitive: true }, 'invoices', true)
    ).toEqual([]);
  });

  it('matches a masked child on its displayed mask while privacy mode is on', () => {
    expect(
      rowsForChild({ branch: 'feat/invoices', effectiveSensitive: true }, MASKED_BRANCH, true).map(
        (row) => row.id
      )
    ).toEqual(['child-a']);
  });

  it('matches a sensitive child by its real branch when privacy mode is off', () => {
    expect(
      rowsForChild({ branch: 'feat/invoices', effectiveSensitive: true }, 'invoices', false).map(
        (row) => row.id
      )
    ).toEqual(['child-a']);
  });

  it('matches a raw HEAD branch on the displayed detached HEAD label', () => {
    expect(rowsForChild({ branch: 'HEAD' }, 'detached').map((row) => row.id)).toEqual(['child-a']);
    expect(rowsForChild({ branch: 'HEAD' }, 'HEAD').map((row) => row.id)).toEqual(['child-a']);
  });

  it('does not match a masked detached HEAD on its raw or displayed label while privacy mode is on', () => {
    const overrides = { branch: 'HEAD', effectiveSensitive: true };

    expect(rowsForChild(overrides, 'detached', true)).toEqual([]);
    expect(rowsForChild(overrides, 'HEAD', true)).toEqual([]);
  });

  it.each([
    ['a missing branch', {}],
    ['a blank branch', { branch: '   ' }],
    ['a completed child', { completed: true, branch: 'feat/invoices' }],
  ] as [string, Partial<ListedEphemeralChild>][])(
    'adds no branch search term for %s',
    (_label, overrides) => {
      expect(rowsForChild(overrides, 'invoices')).toEqual([]);
    }
  );

  it('matches a preparing child by the branch part in its displayed name', () => {
    expect(
      rowsForChild({ phase: 'preparing', branch: 'feat/invoices' }, 'invoices').map((row) => row.id)
    ).toEqual(['child-a']);
  });
});

describe('buildChatroomSwitcherRows displayed child name search', () => {
  const chatrooms = [makeChatroom({ _id: 'c1', name: 'my-project' })];

  function childrenFor(overrides: Partial<ListedEphemeralChild>) {
    return new Map([
      [
        'c1',
        [
          makeChild('child-a', 'c1', {
            name: 'fix-login',
            branch: 'main',
            rememberedBranch: 'fix-login',
            defaultBranch: 'main',
            ...overrides,
          }),
        ],
      ],
    ]);
  }

  it('matches a child by the parent name and the remembered branch', () => {
    const children = childrenFor({});
    expect(rowsByParent(chatrooms, 'my-project', children, true).map((row) => row.id)).toContain(
      'child-a'
    );
    expect(rowsByParent(chatrooms, 'fix-login', children, true).map((row) => row.id)).toEqual([
      'child-a',
    ]);
  });

  it('matches a masked child only on the masked name and mask', () => {
    const masked = childrenFor({ effectiveSensitive: true });

    expect(rowsByParent(chatrooms, 'fix-login', masked, true)).toEqual([]);
    expect(rowsByParent(chatrooms, MASKED_BRANCH, masked, true).map((row) => row.id)).toEqual([
      'child-a',
    ]);
  });
});

describe('buildChatroomSwitcherRows main room branch search', () => {
  const rooms = [
    makeChatroom({ _id: 'c1', name: 'Alpha', branch: 'feat/invoices', sensitive: false }),
    makeChatroom({ _id: 'c2', name: 'Beta', branch: 'feat/invoices', sensitive: true }),
  ];

  it('matches a non-sensitive room by its branch while privacy mode is on', () => {
    expect(rowsByParent(rooms, 'invoices', new Map(), true).map((row) => row.id)).toEqual(['c1']);
  });

  it('matches a sensitive room on the mask only while privacy mode is on', () => {
    expect(rowsByParent(rooms, 'invoices', new Map(), true).map((row) => row.id)).toEqual(['c1']);
    expect(rowsByParent(rooms, MASKED_BRANCH, new Map(), true).map((row) => row.id)).toEqual([
      'c2',
    ]);
  });

  it('matches a sensitive room by its real branch while privacy mode is off', () => {
    expect(rowsByParent(rooms, 'invoices', new Map(), false).map((row) => row.id)).toEqual([
      'c1',
      'c2',
    ]);
  });

  it('keeps the display name match for a sensitive room while privacy mode is on', () => {
    expect(rowsByParent(rooms, 'beta', new Map(), true).map((row) => row.id)).toEqual(['c2']);
  });
});

describe('getEphemeralChildSwitcherName', () => {
  it('uses the fallback name for an unnamed child', () => {
    expect(
      getEphemeralChildSwitcherName(
        makeChild('child-a', 'c1', { name: undefined }),
        'my-project',
        true
      )
    ).toBe('Ephemeral chatroom');
  });

  it('names a child from the parent display name and the remembered branch', () => {
    const child = makeChild('child-a', 'c1', {
      name: 'fix-login',
      branch: 'main',
      rememberedBranch: 'fix-login',
    });
    expect(getEphemeralChildSwitcherName(child, 'my-project', true)).toBe('my-project · fix-login');
    expect(getEphemeralChildSwitcherName(child, undefined, true)).toBe('fix-login');
    expect(
      getEphemeralChildSwitcherName({ ...child, effectiveSensitive: true }, 'my-project', true)
    ).toBe(`my-project · ${MASKED_BRANCH}`);
  });
});

describe('getChatroomSwitcherChildRowHeight', () => {
  it('keeps the 32 px item height when a child shows no branch line', () => {
    expect(getChatroomSwitcherChildRowHeight(makeChild('child-a', 'c1'))).toBe(32);
    expect(getChatroomSwitcherChildRowHeight(makeChild('child-a', 'c1', { branch: '   ' }))).toBe(
      32
    );
    expect(
      getChatroomSwitcherChildRowHeight(
        makeChild('child-a', 'c1', { phase: 'preparing', branch: 'feat/invoices' })
      )
    ).toBe(32);
    expect(
      getChatroomSwitcherChildRowHeight(
        makeChild('child-a', 'c1', { phase: 'starting', branch: 'feat/invoices' })
      )
    ).toBe(32);
    expect(
      getChatroomSwitcherChildRowHeight(
        makeChild('child-a', 'c1', { completed: true, branch: 'feat/invoices' })
      )
    ).toBe(32);
    expect(
      getChatroomSwitcherChildRowHeight(
        makeChild('child-a', 'c1', { branch: '   ', effectiveSensitive: true })
      )
    ).toBe(32);
  });

  it('returns the 46 px branch height for a child that shows a branch line', () => {
    expect(
      getChatroomSwitcherChildRowHeight(makeChild('child-a', 'c1', { branch: 'feat/invoices' }))
    ).toBe(46);
    expect(
      getChatroomSwitcherChildRowHeight(
        makeChild('child-a', 'c1', { phase: 'failed', branch: 'fix/login' })
      )
    ).toBe(46);
    expect(getChatroomSwitcherChildRowHeight(makeChild('child-a', 'c1', { branch: 'HEAD' }))).toBe(
      46
    );
    expect(
      getChatroomSwitcherChildRowHeight(
        makeChild('child-a', 'c1', { branch: 'feat/invoices', effectiveSensitive: true })
      )
    ).toBe(46);
  });

  it('keeps the 46 px branch height for a resting child label with a previous clause', () => {
    expect(
      getChatroomSwitcherChildRowHeight(
        makeChild('child-a', 'c1', {
          branch: 'main',
          rememberedBranch: 'feat/invoices',
          defaultBranch: 'main',
        })
      )
    ).toBe(46);
  });

  it('names the two row heights', () => {
    expect(CHATROOM_SWITCHER_BRANCH_ROW_HEIGHT).toBe(46);
    expect(CHATROOM_SWITCHER_ITEM_ROW_HEIGHT).toBe(32);
  });
});

describe('getChatroomSwitcherItemRowHeight', () => {
  it('keeps the 32 px item height without a branch', () => {
    expect(getChatroomSwitcherItemRowHeight(makeChatroom({ _id: 'c1' }))).toBe(
      CHATROOM_SWITCHER_ITEM_ROW_HEIGHT
    );
    expect(getChatroomSwitcherItemRowHeight(makeChatroom({ _id: 'c1', branch: '   ' }))).toBe(32);
  });

  it('returns the 46 px branch height for a branch, a detached HEAD and a sensitive room', () => {
    expect(
      getChatroomSwitcherItemRowHeight(makeChatroom({ _id: 'c1', branch: 'feat/invoices' }))
    ).toBe(CHATROOM_SWITCHER_BRANCH_ROW_HEIGHT);
    expect(getChatroomSwitcherItemRowHeight(makeChatroom({ _id: 'c1', branch: 'HEAD' }))).toBe(46);
    expect(
      getChatroomSwitcherItemRowHeight(
        makeChatroom({ _id: 'c1', branch: 'feat/invoices', sensitive: true })
      )
    ).toBe(46);
  });
});
