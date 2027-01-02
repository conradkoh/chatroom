import type { ChatroomStatus } from '@/domain/entities/chatroom-status';
import { fuzzyFilter } from '@/lib/fuzzyMatch';
import {
  getEphemeralChildBranch,
  getMainChatroomBranch,
  hasEphemeralChildBranchLine,
  isEphemeralChildNavigable,
  orderEphemeralChildren,
  resolveEphemeralChildDisplayName,
  splitEphemeralListing,
  type EphemeralBranchLineChild,
  type MainChatroomBranchFields,
} from '@/modules/chatroom/components/ephemeral/ephemeralRowState';
import type {
  ChatroomWithStatus,
  ListedEphemeralChild,
} from '@/modules/chatroom/context/ChatroomListingContext';
import {
  getChatroomDisplayName,
  isChatroomActiveForListing,
} from '@/modules/chatroom/viewModels/chatroomViewModel';

// fallow-ignore-next-line unused-export
export const CHATROOM_SWITCHER_ITEM_ROW_HEIGHT = 32;
export const CHATROOM_SWITCHER_HEADING_ROW_HEIGHT = 28;
/** A row with a branch line is two lines tall; without one it keeps the 32 px item height. */
// fallow-ignore-next-line unused-export
export const CHATROOM_SWITCHER_BRANCH_ROW_HEIGHT = 46;

export function getChatroomSwitcherChildRowHeight(child: EphemeralBranchLineChild): number {
  return hasEphemeralChildBranchLine(child)
    ? CHATROOM_SWITCHER_BRANCH_ROW_HEIGHT
    : CHATROOM_SWITCHER_ITEM_ROW_HEIGHT;
}

/**
 * A main item row with a branch line is two lines tall; without one it keeps
 * the 32 px item height. Masking never removes the line, so privacy mode cannot
 * change the height.
 */
export function getChatroomSwitcherItemRowHeight(chatroom: MainChatroomBranchFields): number {
  return getMainChatroomBranch(chatroom, false) === null
    ? CHATROOM_SWITCHER_ITEM_ROW_HEIGHT
    : CHATROOM_SWITCHER_BRANCH_ROW_HEIGHT;
}

const EMPTY_CHATROOM_IDS: ReadonlySet<string> = new Set();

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

/**
 * A main room matches on its display name, its team name, and the branch label
 * its row shows. A masked branch adds only the mask, so it never matches by the
 * real branch text.
 */
export function getChatroomSwitcherKeywords(
  chatroom: Pick<ChatroomWithStatus, 'name' | 'teamName'> & MainChatroomBranchFields,
  privacyModeActive: boolean
): string[] {
  const displayName = getChatroomDisplayName(chatroom);
  const keywords =
    chatroom.teamName && chatroom.teamName !== displayName
      ? [displayName, chatroom.teamName]
      : [displayName];
  const branch = getMainChatroomBranch(chatroom, privacyModeActive);
  return branch === null ? keywords : [...keywords, branch];
}

function scoreChatroomForSearch(
  chatroom: ChatroomWithStatus,
  search: string,
  privacyModeActive: boolean
): number {
  const keywords = getChatroomSwitcherKeywords(chatroom, privacyModeActive);
  const displayName = getChatroomDisplayName(chatroom);
  return Math.max(
    fuzzyFilter(chatroom._id, search, keywords),
    fuzzyFilter(displayName, search, keywords)
  );
}

/** The Cmd K child name: the one displayed-name rule. */
// fallow-ignore-next-line unused-export
export function getEphemeralChildSwitcherName(
  child: ListedEphemeralChild,
  parentDisplayName: string | undefined,
  privacyModeActive: boolean
): string {
  return resolveEphemeralChildDisplayName(
    {
      name: child.name,
      branch: child.branch,
      rememberedBranch: child.rememberedBranch,
      effectiveSensitive: child.effectiveSensitive,
      missingParent: child.missingParent,
      parentDisplayName,
    },
    privacyModeActive
  ).displayName;
}

/**
 * The main chatroom ids that match the Active listing rule: own projected
 * state `active` or `attention`, or a parent in `activeEphemeralParentIds`.
 */
export function getOnlineChatroomIds(
  chatrooms: readonly Pick<ChatroomWithStatus, '_id'>[],
  statuses: ReadonlyMap<string, ChatroomStatus>,
  activeEphemeralParentIds: ReadonlySet<string> = EMPTY_CHATROOM_IDS
): ReadonlySet<string> {
  return new Set(
    chatrooms
      .filter((chatroom) =>
        isChatroomActiveForListing(chatroom, statuses, activeEphemeralParentIds)
      )
      .map((chatroom) => chatroom._id)
  );
}

/**
 * Keeps the current chatroom first, then places online chatrooms before
 * offline chatrooms. Relative order stays stable inside each group.
 */
export function sortChatroomSwitcherChatrooms(
  chatrooms: ChatroomWithStatus[],
  currentChatroomId: string | null,
  onlineChatroomIds: ReadonlySet<string>
): ChatroomWithStatus[] {
  const current = chatrooms.find((chatroom) => chatroom._id === currentChatroomId);
  const rest = chatrooms.filter((chatroom) => chatroom !== current);
  const online = rest.filter((chatroom) => onlineChatroomIds.has(chatroom._id));
  const offline = rest.filter((chatroom) => !onlineChatroomIds.has(chatroom._id));
  return current ? [current, ...online, ...offline] : [...online, ...offline];
}

/**
 * A child matches on its chatroom id, its display name, or the branch label
 * its row shows. The displayed label is the one source: a masked branch
 * matches only the mask, and a row without a branch line adds no branch term.
 */
function scoreEphemeralChildForSearch(
  child: ListedEphemeralChild,
  search: string,
  privacyModeActive: boolean,
  parentDisplayName: string | undefined
): number {
  const name = getEphemeralChildSwitcherName(child, parentDisplayName, privacyModeActive);
  const branch = getEphemeralChildBranch(child, privacyModeActive);
  // The displayed name already contains the parent name and the branch part.
  return fuzzyFilter(child.chatroomId, search, branch === null ? [name] : [name, branch]);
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
  parentName: string;
  /**
   * Render the parent row before its children. False only in search mode
   * when the parent alone does not match and only children match.
   */
  showParentRow: boolean;
  score: number;
  children: { child: ListedEphemeralChild; score: number }[];
}

/**
 * One flat row list for the switcher. In browse mode a parent row always
 * precedes its openable children. In search mode the parent row renders only
 * when the parent itself matches; a child-only match renders only the
 * matching child rows.
 */
export function buildChatroomSwitcherRows(
  chatrooms: ChatroomWithStatus[],
  search: string,
  childrenByParentId: ReadonlyMap<string, readonly ListedEphemeralChild[]> = new Map(),
  onlineChatroomIds: ReadonlySet<string> = EMPTY_CHATROOM_IDS,
  privacyModeActive = false
): ChatroomSwitcherRow[] {
  const query = search.trim();
  const isSearching = query.length > 0;
  const groups = chatrooms.map((parent) =>
    childGroup(parent, query, isSearching, childrenByParentId, privacyModeActive)
  );
  const visible = selectVisibleGroups(groups, isSearching, onlineChatroomIds);
  const heading: ChatroomSwitcherRow[] =
    !isSearching && visible.length > 0
      ? [{ type: 'heading', id: 'chatrooms', label: 'Chatrooms' }]
      : [];
  return [...heading, ...visible.flatMap((group) => groupRows(group, isSearching))];
}

function compareVisibleGroups(
  a: ChildGroup,
  b: ChildGroup,
  onlineChatroomIds: ReadonlySet<string>
): number {
  const aOnline = onlineChatroomIds.has(a.parent._id);
  const bOnline = onlineChatroomIds.has(b.parent._id);
  if (aOnline !== bOnline) return aOnline ? -1 : 1;
  return b.score - a.score;
}

function selectVisibleGroups(
  groups: ChildGroup[],
  isSearching: boolean,
  onlineChatroomIds: ReadonlySet<string>
): ChildGroup[] {
  if (!isSearching) return groups;
  return groups
    .filter((group) => group.score > 0)
    .sort((a, b) => compareVisibleGroups(a, b, onlineChatroomIds));
}

function groupRows(group: ChildGroup, isSearching: boolean): ChatroomSwitcherRow[] {
  const children: ChatroomSwitcherRow[] = group.children
    .filter((entry) => !isSearching || entry.score > 0)
    .map((entry) => ({
      type: 'child',
      id: entry.child.chatroomId,
      child: entry.child,
      parentName: group.parentName,
    }));
  const parentRow: ChatroomSwitcherRow[] = group.showParentRow
    ? [{ type: 'item', id: group.parent._id, chatroom: group.parent }]
    : [];
  return [...parentRow, ...children];
}

function childGroup(
  parent: ChatroomWithStatus,
  query: string,
  isSearching: boolean,
  childrenByParentId: ReadonlyMap<string, readonly ListedEphemeralChild[]>,
  privacyModeActive: boolean
): ChildGroup {
  // `splitEphemeralListing` is the one listing visibility rule and
  // `orderEphemeralChildren` is the one ordering rule.
  const listed = splitEphemeralListing(childrenByParentId.get(parent._id) ?? []).rows.filter(
    isEphemeralChildNavigable
  );
  const parentName = getChatroomDisplayName(parent);
  const children = orderListedEphemeralChildren(listed).map((child) => ({
    child,
    score: isSearching
      ? scoreEphemeralChildForSearch(child, query, privacyModeActive, parentName)
      : 0,
  }));
  const parentScore = isSearching ? scoreChatroomForSearch(parent, query, privacyModeActive) : 0;
  const childScore = children.reduce((best, entry) => Math.max(best, entry.score), 0);
  return {
    parent,
    parentName,
    // Browse mode always shows the parent. Search mode shows the parent
    // only when the parent alone matches (score above zero).
    showParentRow: !isSearching || parentScore > 0,
    children,
    score: Math.max(parentScore, childScore),
  };
}
