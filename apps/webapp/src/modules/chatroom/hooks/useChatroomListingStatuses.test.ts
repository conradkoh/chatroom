import { renderHook } from '@testing-library/react';
import {
  deriveChatroomState,
  type ChatroomActivityStatus,
} from '@workspace/shared/domain/chatroom-activity-status';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useChatroomListingStatuses } from './useChatroomListingStatuses';
import type { ChatroomWithStatus, ListedEphemeralChild } from '../context/ChatroomListingContext';

import type { ChatroomStatus } from '@/domain/entities/chatroom-status';

const PARENT_ID = 'chr_parent';
const OTHER_ID = 'chr_other';
const CHILD_ID = 'chr_child';

const state = vi.hoisted(() => ({
  chatrooms: [] as ChatroomWithStatus[],
  childrenByParent: new Map<string, ListedEphemeralChild[]>(),
  statuses: new Map<string, ChatroomStatus>(),
  statusMapCache: new Map<string, ReadonlyMap<string, ChatroomStatus>>(),
}));

vi.mock('../context/ChatroomListingContext', () => ({
  useChatroomListing: () => ({
    chatrooms: state.chatrooms,
    isLoading: false,
    ephemeralChildrenByParentId: state.childrenByParent,
  }),
}));

/**
 * Mirrors the real `useChatroomStatusMap` contract: the returned Map keeps its
 * reference while the requested ids and their status values stay the same.
 */
vi.mock('./useChatroomStatus', () => ({
  useChatroomStatusMap: (chatroomIds: readonly string[]) => {
    const key = [...chatroomIds].sort().join('\u0000');
    const next = new Map<string, ChatroomStatus>();
    for (const id of chatroomIds) {
      const status = state.statuses.get(id);
      if (status) next.set(id, status);
    }
    const previous = state.statusMapCache.get(key);
    if (previous && sameStatusEntries(previous, next)) {
      return { statuses: previous, isLoading: false };
    }
    state.statusMapCache.set(key, next);
    return { statuses: next, isLoading: false };
  },
}));

function sameStatusEntries(
  previous: ReadonlyMap<string, ChatroomStatus>,
  next: ReadonlyMap<string, ChatroomStatus>
): boolean {
  if (previous.size !== next.size) return false;
  for (const [id, status] of next) {
    if (previous.get(id) !== status) return false;
  }
  return true;
}

function makeChatroom(id: string): ChatroomWithStatus {
  return {
    _id: id,
    _creationTime: 1,
    status: 'active',
    isFavorite: false,
    hasUnread: false,
    hasUnreadHandoff: false,
    sensitive: false,
  };
}

function makeChild(chatroomId: string, parentChatroomId: string, completed = false) {
  return {
    chatroomId: chatroomId as ListedEphemeralChild['chatroomId'],
    parentChatroomId: parentChatroomId as ListedEphemeralChild['parentChatroomId'],
    type: 'ephemeral',
    phase: 'ready',
    completed,
    archived: completed,
    hasUnread: false,
    sensitive: false,
    effectiveSensitive: false,
    missingParent: false,
    createdAt: 1,
  } satisfies ListedEphemeralChild;
}

function makeStatus(chatroomId: string, activityStatus: ChatroomActivityStatus): ChatroomStatus {
  return {
    chatroomId,
    activityStatus,
    state: deriveChatroomState(activityStatus),
    remoteAgentStatus: 'none',
    canStop: false,
  };
}

beforeEach(() => {
  state.chatrooms = [makeChatroom(PARENT_ID), makeChatroom(OTHER_ID)];
  state.childrenByParent = new Map([[PARENT_ID, [makeChild(CHILD_ID, PARENT_ID)]]]);
  state.statuses = new Map([
    [PARENT_ID, makeStatus(PARENT_ID, 'idle')],
    [OTHER_ID, makeStatus(OTHER_ID, 'idle')],
    [CHILD_ID, makeStatus(CHILD_ID, 'working')],
  ]);
  state.statusMapCache = new Map();
});

describe('useChatroomListingStatuses', () => {
  it('keeps the main statuses and the Active parent set stable when a child stays active', () => {
    const { result, rerender } = renderHook(() => useChatroomListingStatuses());
    const firstStatuses = result.current.statuses;
    const firstActiveIds = result.current.activeEphemeralParentIds;

    expect([...firstActiveIds]).toEqual([PARENT_ID]);
    // The listing status map covers the main rooms only.
    expect(firstStatuses.has(CHILD_ID)).toBe(false);

    // The child moves from `working` to `active`; both project to Active.
    state.statuses.set(CHILD_ID, makeStatus(CHILD_ID, 'active'));
    rerender();

    expect(result.current.statuses).toBe(firstStatuses);
    expect(result.current.activeEphemeralParentIds).toBe(firstActiveIds);
  });

  it('changes the Active parent set when its child leaves the active state', () => {
    const { result, rerender } = renderHook(() => useChatroomListingStatuses());
    const firstStatuses = result.current.statuses;
    const firstActiveIds = result.current.activeEphemeralParentIds;
    expect([...firstActiveIds]).toEqual([PARENT_ID]);

    state.statuses.set(CHILD_ID, makeStatus(CHILD_ID, 'idle'));
    rerender();

    expect([...result.current.activeEphemeralParentIds]).toEqual([]);
    expect(result.current.activeEphemeralParentIds).not.toBe(firstActiveIds);
    expect(result.current.statuses).toBe(firstStatuses);
  });

  it('keeps the main statuses stable when a child is completed', () => {
    const { result, rerender } = renderHook(() => useChatroomListingStatuses());
    const firstStatuses = result.current.statuses;
    expect([...result.current.activeEphemeralParentIds]).toEqual([PARENT_ID]);

    state.childrenByParent = new Map([[PARENT_ID, [makeChild(CHILD_ID, PARENT_ID, true)]]]);
    rerender();

    expect([...result.current.activeEphemeralParentIds]).toEqual([]);
    expect(result.current.statuses).toBe(firstStatuses);
  });
});
