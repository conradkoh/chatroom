import { render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ChatroomListingProvider,
  useChatroomListing,
  useOpenChatroomSensitive,
  type ListedEphemeralChild,
} from './ChatroomListingContext';

const { mockQueryState, pathnameState } = vi.hoisted(() => ({
  mockQueryState: { throwOwnedChildren: false },
  pathnameState: { current: '/app' },
}));

vi.mock('next/navigation', () => ({
  usePathname: () => pathnameState.current,
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      listByUser: { name: 'chatrooms:listByUser' },
      listFavoriteIds: { name: 'chatrooms:listFavoriteIds' },
      listUnreadStatus: { name: 'chatrooms:listUnreadStatus' },
      listOwnedEphemeralChildren: { name: 'chatrooms:listOwnedEphemeralChildren' },
    },
  },
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (queryRef: unknown) => {
    const name = (queryRef as { name?: string })?.name ?? '';
    if (name === 'chatrooms:listOwnedEphemeralChildren' && mockQueryState.throwOwnedChildren) {
      throw new Error('owned children read failed');
    }
    return sessionQueryMocks[name];
  },
}));

const sessionQueryMocks: Record<string, unknown> = {};
const CHATROOM_ID = 'chr_test_1234567890';
const OTHER_PARENT_ID = 'chr_other_1234567890';
const UNMARKED_ID = 'chr_unmarked_1234567890';

function listedChild(
  chatroomId: string,
  parentChatroomId: string,
  overrides: Partial<ListedEphemeralChild> = {}
): ListedEphemeralChild {
  return {
    chatroomId: chatroomId as ListedEphemeralChild['chatroomId'],
    parentChatroomId: parentChatroomId as ListedEphemeralChild['parentChatroomId'],
    type: 'ephemeral',
    phase: 'ready',
    archived: false,
    hasUnread: false,
    sensitive: false,
    effectiveSensitive: false,
    missingParent: false,
    createdAt: 0,
    ...overrides,
  };
}

function ListingProbe() {
  const listing = useChatroomListing();
  const {
    chatrooms,
    ephemeralChildren,
    ephemeralChildrenByParentId,
    isEphemeralChildrenLoading,
    handoffNotificationTargets,
  } = listing;

  return (
    <div>
      <div data-testid="context-keys">{Object.keys(listing).sort().join(',')}</div>
      <div data-testid="notification-targets">
        {handoffNotificationTargets === undefined
          ? 'undefined'
          : JSON.stringify(handoffNotificationTargets)}
      </div>
      <div data-testid="children-loading">{isEphemeralChildrenLoading ? 'loading' : 'ready'}</div>
      <div data-testid="children-state">
        {ephemeralChildren === undefined ? 'undefined' : 'defined'}
      </div>
      <div data-testid="flat-children">
        {(ephemeralChildren ?? []).map((child) => child.chatroomId).join(',')}
      </div>
      <div data-testid="grouped-children">
        {[...ephemeralChildrenByParentId.entries()]
          .map(
            ([parentId, children]) =>
              `${parentId}:${children.map((child) => child.chatroomId).join(',')}`
          )
          .join('|')}
      </div>
      <div data-testid="room-sensitivity">
        {(chatrooms ?? [])
          .map((chatroom) => `${chatroom._id}:${chatroom.sensitive ? 'sensitive' : 'plain'}`)
          .join(',')}
      </div>
      {chatrooms ? (
        <ul>
          {chatrooms.map((chatroom) => (
            <li key={chatroom._id} data-testid="room">
              {chatroom._id}:{chatroom.name}:{chatroom.isFavorite ? 'favorite' : 'not-favorite'}
            </li>
          ))}
        </ul>
      ) : (
        <div data-testid="loading">loading</div>
      )}
    </div>
  );
}

function baseChatrooms() {
  return [
    {
      _id: CHATROOM_ID,
      _creationTime: 0,
      status: 'active' as const,
      name: 'Test Chat',
      teamId: 'duo',
      teamName: 'Duo',
      teamRoles: ['planner', 'builder'],
      teamEntryPoint: 'planner',
      lastActivityAt: 0,
    },
  ];
}

describe('ChatroomListingProvider', () => {
  beforeEach(() => {
    mockQueryState.throwOwnedChildren = false;
    pathnameState.current = '/app';
    sessionQueryMocks['chatrooms:listByUser'] = baseChatrooms();
    sessionQueryMocks['chatrooms:listFavoriteIds'] = [CHATROOM_ID];
    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      { chatroomId: CHATROOM_ID, hasUnread: true, hasUnreadHandoff: false },
    ];
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [];
  });

  it('merges base listing, favorite, and unread data without status subscriptions', () => {
    render(
      <ChatroomListingProvider>
        <ListingProbe />
      </ChatroomListingProvider>
    );

    expect(screen.getByTestId('room').textContent).toBe(`${CHATROOM_ID}:Test Chat:favorite`);
  });

  it('normalizes a main room sensitive mark to a boolean', () => {
    sessionQueryMocks['chatrooms:listByUser'] = [
      { ...baseChatrooms()[0], sensitive: true },
      { ...baseChatrooms()[0], _id: OTHER_PARENT_ID, name: 'Plain Chat' },
      {
        ...baseChatrooms()[0],
        _id: UNMARKED_ID,
        name: 'False Chat',
        sensitive: false,
      },
    ];

    render(
      <ChatroomListingProvider>
        <ListingProbe />
      </ChatroomListingProvider>
    );

    expect(screen.getByTestId('room-sensitivity').textContent).toBe(
      `${CHATROOM_ID}:sensitive,${OTHER_PARENT_ID}:plain,${UNMARKED_ID}:plain`
    );
  });

  it('keeps sensitive off a main notification target when the room is marked', () => {
    sessionQueryMocks['chatrooms:listByUser'] = [{ ...baseChatrooms()[0], sensitive: true }];

    render(
      <ChatroomListingProvider>
        <ListingProbe />
      </ChatroomListingProvider>
    );

    const targets = JSON.parse(screen.getByTestId('notification-targets').textContent ?? 'null');
    expect(targets).toEqual([
      {
        _id: CHATROOM_ID,
        name: 'Test Chat',
        teamName: 'Duo',
        hasUnreadHandoff: false,
      },
    ]);
    expect(targets[0]).not.toHaveProperty('sensitive');
  });

  it('groups owned ephemeral children under their parent and keeps query order', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      listedChild('child-new', CHATROOM_ID),
      listedChild('child-old', CHATROOM_ID),
      listedChild('other-child', OTHER_PARENT_ID),
    ];

    render(
      <ChatroomListingProvider>
        <ListingProbe />
      </ChatroomListingProvider>
    );

    expect(screen.getByTestId('children-loading').textContent).toBe('ready');
    expect(screen.getByTestId('flat-children').textContent).toBe('child-new,child-old,other-child');
    expect(screen.getByTestId('grouped-children').textContent).toBe(
      `${CHATROOM_ID}:child-new,child-old|${OTHER_PARENT_ID}:other-child`
    );
    // The main listing is unchanged: children never join `chatrooms`.
    expect(screen.getAllByTestId('room')).toHaveLength(1);
    expect(screen.getByTestId('room').textContent).toBe(`${CHATROOM_ID}:Test Chat:favorite`);
  });

  it('combines main rooms and owned children into handoff notification targets', () => {
    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      { chatroomId: CHATROOM_ID, hasUnread: true, hasUnreadHandoff: true },
      { chatroomId: 'child-new', hasUnread: true, hasUnreadHandoff: true },
    ];
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      { ...listedChild('child-new', CHATROOM_ID), name: 'Child task' },
    ];

    render(
      <ChatroomListingProvider>
        <ListingProbe />
      </ChatroomListingProvider>
    );

    const targets = JSON.parse(screen.getByTestId('notification-targets').textContent ?? 'null');
    expect(targets).toEqual([
      { _id: CHATROOM_ID, name: 'Test Chat', teamName: 'Duo', hasUnreadHandoff: true },
      {
        _id: 'child-new',
        name: 'Child task',
        parentName: 'Test Chat',
        hasUnreadHandoff: true,
      },
    ]);
    expect(targets[1]).not.toHaveProperty('teamName');
    expect(targets[0]).not.toHaveProperty('parentName');
    expect(targets[0]).not.toHaveProperty('branch');
    expect(targets[0]).not.toHaveProperty('missingParent');
  });

  it('carries branch, parentName and missingParent on child targets only', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      { ...listedChild('child-branch', CHATROOM_ID), name: 'Child task', branch: 'feat/invoices' },
      {
        ...listedChild('child-missing-parent', CHATROOM_ID),
        name: 'Orphan task',
        missingParent: true,
        branch: 'feat/orphan',
      },
      { ...listedChild('child-named', CHATROOM_ID), name: 'No branch task' },
    ];

    render(
      <ChatroomListingProvider>
        <ListingProbe />
      </ChatroomListingProvider>
    );

    const targets = JSON.parse(screen.getByTestId('notification-targets').textContent ?? 'null');
    expect(targets[1]).toEqual({
      _id: 'child-branch',
      name: 'Child task',
      parentName: 'Test Chat',
      branch: 'feat/invoices',
      hasUnreadHandoff: false,
    });
    expect(targets[2]).toEqual({
      _id: 'child-missing-parent',
      name: 'Orphan task',
      missingParent: true,
      branch: 'feat/orphan',
      hasUnreadHandoff: false,
    });
    expect(targets[2]).not.toHaveProperty('parentName');
    expect(targets[3]).toEqual({
      _id: 'child-named',
      name: 'No branch task',
      parentName: 'Test Chat',
      hasUnreadHandoff: false,
    });
    expect(targets[3]).not.toHaveProperty('branch');
  });

  it('carries sensitive on a child target only when effectiveSensitive is true', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      listedChild('child-sensitive', CHATROOM_ID, {
        name: 'Sensitive child',
        branch: 'feat/invoices',
        sensitive: false,
        effectiveSensitive: true,
      }),
      listedChild('child-plain', CHATROOM_ID, {
        name: 'Plain child',
        branch: 'feat/login',
        sensitive: false,
        effectiveSensitive: false,
      }),
    ];

    render(
      <ChatroomListingProvider>
        <ListingProbe />
      </ChatroomListingProvider>
    );

    const targets = JSON.parse(screen.getByTestId('notification-targets').textContent ?? 'null');
    expect(targets[0]).not.toHaveProperty('sensitive');
    expect(targets[1]).toEqual({
      _id: 'child-sensitive',
      name: 'Sensitive child',
      parentName: 'Test Chat',
      branch: 'feat/invoices',
      hasUnreadHandoff: false,
      sensitive: true,
    });
    expect(targets[2]).toEqual({
      _id: 'child-plain',
      name: 'Plain child',
      parentName: 'Test Chat',
      branch: 'feat/login',
      hasUnreadHandoff: false,
    });
    expect(targets[2]).not.toHaveProperty('sensitive');
  });

  it('omits parentName when the parent is unnamed and keeps missingParent from the backend', () => {
    sessionQueryMocks['chatrooms:listByUser'] = [{ ...baseChatrooms()[0], name: undefined }];
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      { ...listedChild('child-unnamed-parent', CHATROOM_ID), name: 'Child task' },
    ];

    render(
      <ChatroomListingProvider>
        <ListingProbe />
      </ChatroomListingProvider>
    );

    const targets = JSON.parse(screen.getByTestId('notification-targets').textContent ?? 'null');
    expect(targets[1]).toEqual({
      _id: 'child-unnamed-parent',
      name: 'Child task',
      hasUnreadHandoff: false,
    });
    expect(targets[1]).not.toHaveProperty('parentName');
    expect(targets[1]).not.toHaveProperty('missingParent');
  });

  it('keeps notification targets undefined while the owned-child read is loading', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = undefined;

    render(
      <ChatroomListingProvider>
        <ListingProbe />
      </ChatroomListingProvider>
    );

    expect(screen.getByTestId('notification-targets').textContent).toBe('undefined');
    expect(screen.getByTestId('room').textContent).toBe(`${CHATROOM_ID}:Test Chat:favorite`);
  });

  it('keeps notification targets undefined while the main listing is loading', () => {
    sessionQueryMocks['chatrooms:listByUser'] = undefined;
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      { ...listedChild('child-new', CHATROOM_ID), name: 'Child task' },
    ];

    render(
      <ChatroomListingProvider>
        <ListingProbe />
      </ChatroomListingProvider>
    );

    expect(screen.getByTestId('notification-targets').textContent).toBe('undefined');
    expect(screen.getByTestId('children-state').textContent).toBe('defined');
  });

  it('keeps notification targets undefined while unread status is loading', () => {
    sessionQueryMocks['chatrooms:listUnreadStatus'] = undefined;
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      { ...listedChild('child-new', CHATROOM_ID), name: 'Child task' },
    ];

    render(
      <ChatroomListingProvider>
        <ListingProbe />
      </ChatroomListingProvider>
    );

    expect(screen.getByTestId('notification-targets').textContent).toBe('undefined');
    expect(screen.getByTestId('children-state').textContent).toBe('defined');
  });

  it('defaults a child with no unread status row to no handoff', () => {
    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      { chatroomId: CHATROOM_ID, hasUnread: false, hasUnreadHandoff: false },
    ];
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      { ...listedChild('child-without-status', CHATROOM_ID), name: 'Child task' },
    ];

    render(
      <ChatroomListingProvider>
        <ListingProbe />
      </ChatroomListingProvider>
    );

    expect(JSON.parse(screen.getByTestId('notification-targets').textContent ?? 'null')).toEqual([
      { _id: CHATROOM_ID, name: 'Test Chat', teamName: 'Duo', hasUnreadHandoff: false },
      {
        _id: 'child-without-status',
        name: 'Child task',
        parentName: 'Test Chat',
        hasUnreadHandoff: false,
      },
    ]);
  });

  it('keeps the unread handoff map out of the public listing context', () => {
    render(
      <ChatroomListingProvider>
        <ListingProbe />
      </ChatroomListingProvider>
    );

    expect(screen.getByTestId('context-keys').textContent).toBe(
      [
        'chatrooms',
        'ephemeralChildren',
        'ephemeralChildrenByParentId',
        'handoffNotificationTargets',
        'isEphemeralChildrenLoading',
        'isLoading',
      ].join(',')
    );
  });

  it('keeps the main listing while the owned-child read is loading', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = undefined;

    render(
      <ChatroomListingProvider>
        <ListingProbe />
      </ChatroomListingProvider>
    );

    expect(screen.getByTestId('room').textContent).toBe(`${CHATROOM_ID}:Test Chat:favorite`);
    expect(screen.getByTestId('children-state').textContent).toBe('undefined');
    expect(screen.getByTestId('children-loading').textContent).toBe('loading');
    expect(screen.getByTestId('grouped-children').textContent).toBe('');
  });

  it('keeps every main card and prints no error text when the owned-child read fails', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockQueryState.throwOwnedChildren = true;

    try {
      const { container } = render(
        <ChatroomListingProvider>
          <ListingProbe />
        </ChatroomListingProvider>
      );

      expect(screen.getAllByTestId('room')).toHaveLength(1);
      expect(screen.getByTestId('room').textContent).toBe(`${CHATROOM_ID}:Test Chat:favorite`);
      expect(screen.getByTestId('children-state').textContent).toBe('undefined');
      expect(screen.getByTestId('children-loading').textContent).toBe('loading');
      expect(screen.getByTestId('flat-children').textContent).toBe('');
      expect(screen.getByTestId('grouped-children').textContent).toBe('');
      expect(JSON.parse(screen.getByTestId('notification-targets').textContent ?? 'null')).toEqual([
        { _id: CHATROOM_ID, name: 'Test Chat', teamName: 'Duo', hasUnreadHandoff: false },
      ]);
      expect(container.textContent).not.toContain('owned children read failed');
      expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument();
    } finally {
      consoleError.mockRestore();
    }
  });

  it('reports an empty owned-child read as loaded, not loading', () => {
    render(
      <ChatroomListingProvider>
        <ListingProbe />
      </ChatroomListingProvider>
    );

    expect(screen.getByTestId('children-loading').textContent).toBe('ready');
    expect(screen.getByTestId('children-state').textContent).toBe('defined');
    expect(screen.getByTestId('flat-children').textContent).toBe('');
    expect(screen.getByTestId('grouped-children').textContent).toBe('');
  });

  it('retries the owned-child read after navigation', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockQueryState.throwOwnedChildren = true;

    try {
      const { rerender } = render(
        <ChatroomListingProvider>
          <ListingProbe />
        </ChatroomListingProvider>
      );
      expect(screen.getByTestId('children-state').textContent).toBe('undefined');

      mockQueryState.throwOwnedChildren = false;
      sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
        listedChild('child-after-nav', CHATROOM_ID),
      ];
      pathnameState.current = '/app/chatrooms';
      rerender(
        <ChatroomListingProvider>
          <ListingProbe />
        </ChatroomListingProvider>
      );

      expect(screen.getByTestId('room').textContent).toBe(`${CHATROOM_ID}:Test Chat:favorite`);
      expect(screen.getByTestId('children-state').textContent).toBe('defined');
      expect(screen.getByTestId('children-loading').textContent).toBe('ready');
      expect(screen.getByTestId('grouped-children').textContent).toBe(
        `${CHATROOM_ID}:child-after-nav`
      );
    } finally {
      consoleError.mockRestore();
    }
  });
});

function OpenSensitivityProbe({ chatroomId }: { chatroomId: string }) {
  return <div data-testid="open-sensitive">{String(useOpenChatroomSensitive(chatroomId))}</div>;
}

describe('useOpenChatroomSensitive', () => {
  beforeEach(() => {
    sessionQueryMocks['chatrooms:listByUser'] = baseChatrooms();
    sessionQueryMocks['chatrooms:listFavoriteIds'] = [CHATROOM_ID];
    sessionQueryMocks['chatrooms:listUnreadStatus'] = [
      { chatroomId: CHATROOM_ID, hasUnread: true, hasUnreadHandoff: false },
    ];
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [];
  });

  it('reads a main room own sensitive mark and treats an absent mark as false', () => {
    sessionQueryMocks['chatrooms:listByUser'] = [
      { ...baseChatrooms()[0], sensitive: true },
      { ...baseChatrooms()[0], _id: OTHER_PARENT_ID, name: 'Plain Chat' },
      { ...baseChatrooms()[0], _id: UNMARKED_ID, name: 'False Chat', sensitive: false },
    ];

    const { rerender } = render(
      <ChatroomListingProvider>
        <OpenSensitivityProbe chatroomId={CHATROOM_ID} />
      </ChatroomListingProvider>
    );
    expect(screen.getByTestId('open-sensitive').textContent).toBe('true');

    rerender(
      <ChatroomListingProvider>
        <OpenSensitivityProbe chatroomId={OTHER_PARENT_ID} />
      </ChatroomListingProvider>
    );
    expect(screen.getByTestId('open-sensitive').textContent).toBe('false');

    rerender(
      <ChatroomListingProvider>
        <OpenSensitivityProbe chatroomId={UNMARKED_ID} />
      </ChatroomListingProvider>
    );
    expect(screen.getByTestId('open-sensitive').textContent).toBe('false');
  });

  it('reads an ephemeral child effectiveSensitive, including the parent mark', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [
      listedChild('child-from-parent', CHATROOM_ID, {
        sensitive: false,
        effectiveSensitive: true,
      }),
      listedChild('child-plain', CHATROOM_ID, {
        sensitive: false,
        effectiveSensitive: false,
      }),
    ];

    const { rerender } = render(
      <ChatroomListingProvider>
        <OpenSensitivityProbe chatroomId="child-from-parent" />
      </ChatroomListingProvider>
    );
    expect(screen.getByTestId('open-sensitive').textContent).toBe('true');

    rerender(
      <ChatroomListingProvider>
        <OpenSensitivityProbe chatroomId="child-plain" />
      </ChatroomListingProvider>
    );
    expect(screen.getByTestId('open-sensitive').textContent).toBe('false');
  });

  it('fails closed while either listing is loading and reads false for an unlisted id after load', () => {
    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = undefined;

    const { rerender } = render(
      <ChatroomListingProvider>
        <OpenSensitivityProbe chatroomId={CHATROOM_ID} />
      </ChatroomListingProvider>
    );
    // A main room is listed before the owned-child read finishes.
    expect(screen.getByTestId('open-sensitive').textContent).toBe('false');

    rerender(
      <ChatroomListingProvider>
        <OpenSensitivityProbe chatroomId="child-unloaded" />
      </ChatroomListingProvider>
    );
    // The owned-child listing is loading, so the unlisted child reads sensitive.
    expect(screen.getByTestId('open-sensitive').textContent).toBe('true');

    sessionQueryMocks['chatrooms:listOwnedEphemeralChildren'] = [];
    rerender(
      <ChatroomListingProvider>
        <OpenSensitivityProbe chatroomId="child-unloaded" />
      </ChatroomListingProvider>
    );
    // Both listings are loaded and hold no matching id.
    expect(screen.getByTestId('open-sensitive').textContent).toBe('false');

    sessionQueryMocks['chatrooms:listByUser'] = undefined;
    rerender(
      <ChatroomListingProvider>
        <OpenSensitivityProbe chatroomId={CHATROOM_ID} />
      </ChatroomListingProvider>
    );
    // The main listing is loading, so the unlisted main room reads sensitive.
    expect(screen.getByTestId('open-sensitive').textContent).toBe('true');

    sessionQueryMocks['chatrooms:listByUser'] = baseChatrooms();
    rerender(
      <ChatroomListingProvider>
        <OpenSensitivityProbe chatroomId={CHATROOM_ID} />
      </ChatroomListingProvider>
    );
    expect(screen.getByTestId('open-sensitive').textContent).toBe('false');
  });
});
