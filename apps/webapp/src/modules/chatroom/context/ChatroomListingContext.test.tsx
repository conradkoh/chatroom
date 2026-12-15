import { render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ChatroomListingProvider,
  useChatroomListing,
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

function listedChild(chatroomId: string, parentChatroomId: string): ListedEphemeralChild {
  return {
    chatroomId: chatroomId as ListedEphemeralChild['chatroomId'],
    parentChatroomId: parentChatroomId as ListedEphemeralChild['parentChatroomId'],
    type: 'ephemeral',
    phase: 'ready',
    archived: false,
    hasUnread: false,
    missingParent: false,
    createdAt: 0,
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
      { _id: 'child-new', name: 'Child task', hasUnreadHandoff: true },
    ]);
    expect(targets[1]).not.toHaveProperty('teamName');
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
      { _id: 'child-without-status', name: 'Child task', hasUnreadHandoff: false },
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
