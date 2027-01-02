import {
  deriveChatroomState,
  isChatroomStopAvailable,
  type ChatroomActivityStatus,
} from '@workspace/shared/domain/chatroom-activity-status';
import { describe, expect, it } from 'vitest';

import {
  deriveActiveEphemeralParentIds,
  sameChatroomIdSet,
} from './deriveActiveEphemeralParentIds';
import type { ListedEphemeralChild } from '../context/ChatroomListingContext';

import type { ChatroomRemoteAgentStatus, ChatroomStatus } from '@/domain/entities/chatroom-status';

function makeStatus(
  chatroomId: string,
  activityStatus: ChatroomActivityStatus,
  remoteAgentStatus: ChatroomRemoteAgentStatus = 'none'
): ChatroomStatus {
  return {
    chatroomId,
    activityStatus,
    state: deriveChatroomState(activityStatus),
    remoteAgentStatus,
    canStop: remoteAgentStatus === 'running' || isChatroomStopAvailable(activityStatus),
  };
}

function makeChild(
  chatroomId: string,
  parentChatroomId: string,
  completed = false
): ListedEphemeralChild {
  return {
    // Test fixtures carry readable ids; the branded id type is compile-time only.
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
  };
}

function groupByParent(
  children: readonly ListedEphemeralChild[]
): ReadonlyMap<string, ListedEphemeralChild[]> {
  const byParent = new Map<string, ListedEphemeralChild[]>();
  for (const child of children) {
    const group = byParent.get(child.parentChatroomId);
    if (group) group.push(child);
    else byParent.set(child.parentChatroomId, [child]);
  }
  return byParent;
}

describe('deriveActiveEphemeralParentIds', () => {
  it('names a parent whose working child is active', () => {
    const children = groupByParent([makeChild('child-1', 'parent')]);
    const statuses = new Map([['child-1', makeStatus('child-1', 'working', 'running')]]);

    expect([...deriveActiveEphemeralParentIds(children, statuses)]).toEqual(['parent']);
  });

  it('names a parent whose stuck child is in attention', () => {
    const children = groupByParent([makeChild('child-1', 'parent')]);
    const statuses = new Map([['child-1', makeStatus('child-1', 'stuck', 'running')]]);

    expect([...deriveActiveEphemeralParentIds(children, statuses)]).toEqual(['parent']);
  });

  it('names a parent when one of two children is active', () => {
    const children = groupByParent([
      makeChild('child-offline', 'parent'),
      makeChild('child-active', 'parent'),
    ]);
    const statuses = new Map([
      ['child-offline', makeStatus('child-offline', 'idle')],
      ['child-active', makeStatus('child-active', 'active')],
    ]);

    expect([...deriveActiveEphemeralParentIds(children, statuses)]).toEqual(['parent']);
  });

  it('leaves out a parent whose children are all offline', () => {
    const children = groupByParent([makeChild('child-1', 'parent')]);
    const statuses = new Map([['child-1', makeStatus('child-1', 'idle')]]);

    expect([...deriveActiveEphemeralParentIds(children, statuses)]).toEqual([]);
  });

  it('leaves out a parent whose online child is completed', () => {
    const children = groupByParent([makeChild('child-1', 'parent', true)]);
    const statuses = new Map([['child-1', makeStatus('child-1', 'working', 'running')]]);

    expect([...deriveActiveEphemeralParentIds(children, statuses)]).toEqual([]);
  });

  it('leaves out a parent when only its completed child is online and its live child is offline', () => {
    const children = groupByParent([
      makeChild('child-completed', 'parent', true),
      makeChild('child-live', 'parent'),
    ]);
    const statuses = new Map([
      ['child-completed', makeStatus('child-completed', 'working', 'running')],
      ['child-live', makeStatus('child-live', 'idle')],
    ]);

    expect([...deriveActiveEphemeralParentIds(children, statuses)]).toEqual([]);
  });

  it('leaves out a parent while its child status has not arrived', () => {
    const children = groupByParent([makeChild('child-1', 'parent')]);

    expect([...deriveActiveEphemeralParentIds(children, new Map())]).toEqual([]);
  });

  it('names each parent whose own children are active and ignores other parents', () => {
    const children = groupByParent([
      makeChild('child-a', 'parent-a'),
      makeChild('child-b', 'parent-b'),
    ]);
    const statuses = new Map([
      ['child-a', makeStatus('child-a', 'working', 'running')],
      ['child-b', makeStatus('child-b', 'idle')],
    ]);

    expect([...deriveActiveEphemeralParentIds(children, statuses)]).toEqual(['parent-a']);
  });

  it('returns an empty set when there are no children', () => {
    expect([...deriveActiveEphemeralParentIds(new Map(), new Map())]).toEqual([]);
  });
});

describe('sameChatroomIdSet', () => {
  it('is true for an identical set reference', () => {
    const set = new Set(['parent']);

    expect(sameChatroomIdSet(set, set)).toBe(true);
  });

  it('is true for different set objects that hold the same ids', () => {
    expect(
      sameChatroomIdSet(new Set(['parent-a', 'parent-b']), new Set(['parent-b', 'parent-a']))
    ).toBe(true);
  });

  it('is false when the sizes or the members differ', () => {
    expect(sameChatroomIdSet(new Set(['parent']), new Set(['parent', 'other']))).toBe(false);
    expect(sameChatroomIdSet(new Set(['parent']), new Set(['other']))).toBe(false);
  });
});
