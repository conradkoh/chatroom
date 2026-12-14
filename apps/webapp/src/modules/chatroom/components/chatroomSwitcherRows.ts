import { fuzzyFilter } from '@/lib/fuzzyMatch';
import { EPHEMERAL_CHILD_FALLBACK_NAME } from '@/modules/chatroom/components/ephemeral/ephemeralCopy';
import {
  getEphemeralChildRowModel,
  orderEphemeralChildren,
} from '@/modules/chatroom/components/ephemeral/ephemeralRowState';
import type {
  ChatroomWithStatus,
  ListedEphemeralChild,
} from '@/modules/chatroom/context/ChatroomListingContext';
import { getChatroomDisplayName } from '@/modules/chatroom/viewModels/chatroomViewModel';

export const CHATROOM_SWITCHER_ITEM_ROW_HEIGHT = 32;
export const CHATROOM_SWITCHER_HEADING_ROW_HEIGHT = 28;

export type ChatroomSwitcherRow =
  | { type: 'heading'; id: string; label: string }
  | { type: 'item'; id: string; chatroom: ChatroomWithStatus }
  | {
      type: 'child';
      id: string;
      child: ListedEphemeralChild;
      /** Display name of the parent row this child sits under. */
      parentName: string;
    };

export function getChatroomSwitcherKeywords(
  chatroom: Pick<ChatroomWithStatus, 'name' | 'teamName'>
): string[] {
  const displayName = getChatroomDisplayName(chatroom);
  if (chatroom.teamName && chatroom.teamName !== displayName) {
    return [displayName, chatroom.teamName];
  }
  return [displayName];
}

// fallow-ignore-next-line unused-export — consumed by unit tests
export function scoreChatroomForSearch(chatroom: ChatroomWithStatus, search: string): number {
  const keywords = getChatroomSwitcherKeywords(chatroom);
  const displayName = getChatroomDisplayName(chatroom);
  return Math.max(
    fuzzyFilter(chatroom._id, search, keywords),
    fuzzyFilter(displayName, search, keywords)
  );
}

// fallow-ignore-next-line unused-export — consumed by unit tests
export function filterChatroomsForSearch(
  chatrooms: ChatroomWithStatus[],
  search: string
): ChatroomWithStatus[] {
  const q = search.trim();
  if (!q) return chatrooms;
  return chatrooms
    .map((chatroom) => ({ chatroom, score: scoreChatroomForSearch(chatroom, q) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.chatroom);
}

export function getEphemeralChildSwitcherName(child: ListedEphemeralChild): string {
  return child.name || EPHEMERAL_CHILD_FALLBACK_NAME;
}

function scoreEphemeralChildForSearch(child: ListedEphemeralChild, search: string): number {
  const name = getEphemeralChildSwitcherName(child);
  return Math.max(fuzzyFilter(child.chatroomId, search, [name]), fuzzyFilter(name, search));
}

/** Apply the shared child ordering rule, then keep the listed rows by chatroom id. */
function orderListedEphemeralChildren(
  children: readonly ListedEphemeralChild[]
): ListedEphemeralChild[] {
  const byChatroomId = new Map(children.map((child) => [child.chatroomId, child]));
  return orderEphemeralChildren(children).flatMap((ordered) => {
    const listed = byChatroomId.get(ordered.chatroomId);
    return listed ? [listed] : [];
  });
}

interface ChildGroup {
  parent: ChatroomWithStatus;
  score: number;
  children: { child: ListedEphemeralChild; score: number }[];
}

/**
 * One flat row list for the switcher. A parent row always precedes its openable
 * children, so a child is an anchor plus its own row and never a top-level row.
 */
export function buildChatroomSwitcherRows(
  chatrooms: ChatroomWithStatus[],
  search: string,
  childrenByParentId: ReadonlyMap<string, readonly ListedEphemeralChild[]> = new Map()
): ChatroomSwitcherRow[] {
  const query = search.trim();
  const isSearching = query.length > 0;
  const groups = chatrooms.map((parent) =>
    childGroup(parent, query, isSearching, childrenByParentId)
  );
  const visible = selectVisibleGroups(groups, isSearching);
  const heading: ChatroomSwitcherRow[] =
    !isSearching && visible.length > 0
      ? [{ type: 'heading', id: 'chatrooms', label: 'Chatrooms' }]
      : [];
  return [...heading, ...visible.flatMap((group) => groupRows(group, isSearching))];
}

function selectVisibleGroups(groups: ChildGroup[], isSearching: boolean): ChildGroup[] {
  if (!isSearching) return groups;
  return groups.filter((group) => group.score > 0).sort((a, b) => b.score - a.score);
}

function groupRows(group: ChildGroup, isSearching: boolean): ChatroomSwitcherRow[] {
  const parentName = getChatroomDisplayName(group.parent);
  const children: ChatroomSwitcherRow[] = group.children
    .filter((entry) => !isSearching || entry.score > 0)
    .map((entry) => ({
      type: 'child',
      id: entry.child.chatroomId,
      child: entry.child,
      parentName,
    }));
  return [{ type: 'item', id: group.parent._id, chatroom: group.parent }, ...children];
}

function childGroup(
  parent: ChatroomWithStatus,
  query: string,
  isSearching: boolean,
  childrenByParentId: ReadonlyMap<string, readonly ListedEphemeralChild[]>
): ChildGroup {
  // `getEphemeralChildRowModel` is the one navigability rule and
  // `orderEphemeralChildren` is the one ordering rule.
  const openable = (childrenByParentId.get(parent._id) ?? []).filter(
    (child) => getEphemeralChildRowModel(child, undefined).navigable
  );
  const children = orderListedEphemeralChildren(openable).map((child) => ({
    child,
    score: isSearching ? scoreEphemeralChildForSearch(child, query) : 0,
  }));
  const parentScore = isSearching ? scoreChatroomForSearch(parent, query) : 0;
  const childScore = children.reduce((best, entry) => Math.max(best, entry.score), 0);
  return { parent, children, score: Math.max(parentScore, childScore) };
}
