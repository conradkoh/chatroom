/**
 * The one pure rule module for the ephemeral child row: dot, word, note,
 * actions, menu and ordering. The sidebar group and the mobile sheet both read
 * it, so the two surfaces cannot diverge. It also owns the branch label and
 * mask rule that every branch-name surface reads, for child rows and main
 * chatroom rows.
 */

import type { ChatroomActivityStatus } from '@workspace/shared/domain/chatroom-activity-status';
import { isRestingBranch } from '@workspace/shared/domain/resting-branch';

import {
  EPHEMERAL_CHILD_FALLBACK_NAME,
  EPHEMERAL_CHILD_NAME_SEPARATOR,
  EPHEMERAL_COMPLETED_LABEL,
  EPHEMERAL_BRANCH_LABELS,
  formatPreviousBranchLabel,
  EPHEMERAL_CLEANUP_COPY,
  EPHEMERAL_CREDENTIAL_WARNING_LABELS,
  EPHEMERAL_ERROR_LABELS,
  EPHEMERAL_FAILURE_FALLBACK,
  EPHEMERAL_STATE_LABELS,
  EPHEMERAL_STEP_LABELS,
  lookupCleanupFailure,
  lookupDeleteFailure,
} from './ephemeralCopy';
import type { EphemeralChild } from './types';
import {
  getChatroomActivityIndicatorClasses,
  getChatroomActivityIndicatorLoadingClasses,
} from '../../utils/activityStatusDisplay';

const AMBER_PULSE =
  'w-1.5 h-1.5 flex-shrink-0 bg-chatroom-status-warning animate-chatroom-status-pulse';
const RED = 'w-1.5 h-1.5 flex-shrink-0 bg-chatroom-status-error';
const MUTED = 'w-1.5 h-1.5 flex-shrink-0 bg-chatroom-text-muted opacity-40';

export type EphemeralChildNote =
  | { kind: 'failure'; testId: 'ephemeral-child-failure'; text: string }
  | { kind: 'warning'; testId: 'ephemeral-child-credential-warning'; text: string }
  | {
      kind: 'cleanup';
      testId: 'ephemeral-child-cleanup';
      cleanupState: 'pending' | 'failed';
      text: string;
    };

export interface EphemeralChildRowModel {
  completed: boolean;
  navigable: boolean;
  /** The one displayed name for this row: composed, or the child's own name. */
  displayName: string;
  /**
   * The branch label of this child's primary workspace: the live branch, the
   * mask when the child is effectively sensitive and privacy mode is on, or
   * null when the row shows none. Never adds a previous clause.
   */
  branch: string | null;
  /** Full indicator classes, including the 6x6 base. */
  indicatorClassName: string;
  /** `null` for a ready row: the dot is the status, like a normal room. */
  word: string | null;
  wordClassName: string;
  note: EphemeralChildNote | null;
  showAgentControls: boolean;
  showRetrySetup: boolean;
  showRetryDelete: boolean;
  menu: {
    canToggleRead: boolean;
    canComplete: boolean;
    canRetryCleanup: boolean;
    /** False only for a non-completed child in deleting or delete-failed. */
    canMarkSensitive: boolean;
    /** True only while the row shows the child's own name, never a composed name. */
    canRename: boolean;
  };
  /** True when at least one item exists. A row with no items attaches no menu and no `aria-haspopup`. */
  hasMenu: boolean;
}

function phaseWord(child: EphemeralChild): string | null {
  if (child.phase === 'ready') return null;
  return EPHEMERAL_STATE_LABELS[child.phase];
}

/**
 * The one masked-branch text. Six U+2022 bullets: no branch length, no branch
 * content. Every masked surface renders this constant.
 */
// fallow-ignore-next-line unused-export
export const MASKED_BRANCH = '••••••';

/** The three branch facts the one label rule reads. */
export interface BranchLabelInput {
  /** Live head branch; raw 'HEAD' means detached. */
  branch?: string;
  /** Remembered last non-resting branch of the workspace. */
  rememberedBranch?: string;
  /** Resolved repository default branch; absent means unknown. */
  defaultBranch?: string;
}

/** True when the current branch is resting and the remembered branch is a different non-resting name. */
function showsPreviousClause(
  branch: string,
  remembered: string,
  defaultBranch: string | undefined
): boolean {
  return isRestingBranch(branch, defaultBranch) && !isRestingBranch(remembered, defaultBranch);
}

/** The remembered branch to show for a resting current branch, or undefined for no previous clause. */
function previousBranchFor(input: BranchLabelInput, branch: string): string | undefined {
  const remembered = input.rememberedBranch?.trim();
  if (!remembered || remembered === branch) return undefined;
  return showsPreviousClause(branch, remembered, input.defaultBranch) ? remembered : undefined;
}

/** A named branch: current plus the previous clause only when the resting rule applies. */
function formatNamedBranch(input: BranchLabelInput, branch: string): string {
  const remembered = previousBranchFor(input, branch);
  return remembered === undefined ? branch : formatPreviousBranchLabel(branch, remembered);
}

/**
 * The one branch display rule.
 * Precedence: blank -> null; masked -> MASKED_BRANCH alone; 'HEAD' -> detached HEAD;
 * resting current with a different non-resting remembered -> current (previously: remembered);
 * else -> current.
 */
export function formatBranchLabel(input: BranchLabelInput, masked = false): string | null {
  const branch = input.branch?.trim();
  if (!branch) return null;
  if (masked) return MASKED_BRANCH;
  if (branch === 'HEAD') return EPHEMERAL_BRANCH_LABELS.detachedHead;
  return formatNamedBranch(input, branch);
}

/**
 * The one branch-mask rule for the listing surfaces and the handoff
 * notification title: mask a branch only when the chatroom is sensitive and
 * privacy mode is on. A non-sensitive chatroom never masks, and privacy mode
 * off unmasks every branch. The open chatroom bottom bar never masks.
 */
function shouldMaskBranch(sensitive: boolean, privacyModeActive: boolean): boolean {
  return sensitive && privacyModeActive;
}

/** The facts the one ephemeral child displayed-name rule reads. */
export interface EphemeralChildDisplayNameInput {
  /** The child's own stored name; blank or absent uses EPHEMERAL_CHILD_FALLBACK_NAME. */
  name?: string;
  /** Live head branch of the child's primary workspace; raw 'HEAD' means detached. */
  branch?: string;
  /** Remembered last non-resting branch of the child's primary workspace. */
  rememberedBranch?: string;
  /** The child's own mark or its parent main chatroom's mark. */
  effectiveSensitive: boolean;
  /** True when the parent chatroom row is missing or deleted. */
  missingParent: boolean;
  /** Parent row display name; ignored when missingParent is true. */
  parentDisplayName?: string;
}

export interface EphemeralChildDisplayName {
  /** The one displayed name every child surface reads. */
  displayName: string;
  /** True when the name is <parent display name> · <branch part>. */
  composed: boolean;
}

/** The branch part: remembered branch, else a named live branch. Undefined when none. */
function childBranchPart(input: EphemeralChildDisplayNameInput): string | undefined {
  const remembered = input.rememberedBranch?.trim();
  if (remembered) return remembered;
  const live = input.branch?.trim();
  return live && live !== 'HEAD' ? live : undefined;
}

/**
 * The one ephemeral child displayed-name rule.
 * Composed: <parent display name> · <branch part>, with the branch part masked
 * while the mask rule applies. Own-name fallback: the child's own name, else
 * 'Ephemeral chatroom', when the parent row is missing or no branch part exists.
 */
// fallow-ignore-next-line complexity
export function resolveEphemeralChildDisplayName(
  input: EphemeralChildDisplayNameInput,
  privacyModeActive: boolean
): EphemeralChildDisplayName {
  const ownName = input.name?.trim() || EPHEMERAL_CHILD_FALLBACK_NAME;
  const parent = input.missingParent ? undefined : input.parentDisplayName?.trim();
  const branchPart = childBranchPart(input);
  if (!parent || !branchPart) return { displayName: ownName, composed: false };
  const part = shouldMaskBranch(input.effectiveSensitive, privacyModeActive)
    ? MASKED_BRANCH
    : branchPart;
  return {
    displayName: `${parent}${EPHEMERAL_CHILD_NAME_SEPARATOR}${part}`,
    composed: true,
  };
}

/** The main chatroom fields the row branch rule reads: branch facts and the room's own sensitive mark. */
export interface MainChatroomBranchFields extends BranchLabelInput {
  sensitive: boolean;
}

/**
 * The main chatroom row branch label and the branch text its search matches.
 * It masks a sensitive room only while privacy mode is on, so the row label
 * and the search term stay one rule. Returns null when the branch is unknown.
 */
export function getMainChatroomBranch(
  chatroom: MainChatroomBranchFields,
  privacyModeActive: boolean
): string | null {
  return formatBranchLabel(chatroom, shouldMaskBranch(chatroom.sensitive, privacyModeActive));
}

/**
 * The one nested branch-line style pair. The sidebar nested row and the Cmd K
 * child row read these strings, so the two surfaces cannot drift.
 */
export const EPHEMERAL_BRANCH_LINE_CLASSES =
  'flex min-w-0 items-center gap-1 leading-3 text-[9px] font-mono uppercase tracking-wider text-chatroom-text-secondary';
export const EPHEMERAL_BRANCH_TEXT_CLASSES = 'min-w-0 flex-1 truncate';
export const EPHEMERAL_BRANCH_ICON_SIZE = 10;

/** The child fields the branch-line rule reads: row guards, live branch, and the sensitive mark. */
export type EphemeralBranchLineChild = Pick<
  EphemeralChild,
  'completed' | 'phase' | 'branch' | 'effectiveSensitive'
>;

/** Completed rows and the two pre-copy phases show no branch line. */
function showsBranchLine(child: EphemeralBranchLineChild): boolean {
  return !child.completed && child.phase !== 'preparing' && child.phase !== 'starting';
}

/** True when the child row renders a branch line: a visible phase and a known branch. */
export function hasEphemeralChildBranchLine(child: EphemeralBranchLineChild): boolean {
  return showsBranchLine(child) && formatBranchLabel({ branch: child.branch }) !== null;
}

/**
 * The one child-row branch label rule: live branch only, no previous clause.
 * A sensitive child masks only while privacy mode is on, and privacy mode off
 * shows the real branch. A row without a branch line returns null.
 */
export function getEphemeralChildBranch(
  child: EphemeralBranchLineChild,
  privacyModeActive: boolean
): string | null {
  if (!showsBranchLine(child)) return null;
  return formatBranchLabel(
    { branch: child.branch },
    shouldMaskBranch(child.effectiveSensitive, privacyModeActive)
  );
}

function phaseIndicator(
  child: EphemeralChild,
  activityStatus: ChatroomActivityStatus | undefined
): string {
  if (child.phase === 'ready') {
    return activityStatus
      ? getChatroomActivityIndicatorClasses(activityStatus)
      : getChatroomActivityIndicatorLoadingClasses();
  }
  const indicators = {
    preparing: AMBER_PULSE,
    starting: AMBER_PULSE,
    deleting: AMBER_PULSE,
    failed: RED,
    'delete-failed': RED,
  };
  return indicators[child.phase];
}

function setupFailureText(child: EphemeralChild): string {
  const parts = [
    child.errorCategory && EPHEMERAL_ERROR_LABELS[child.errorCategory],
    child.failedStep && EPHEMERAL_STEP_LABELS[child.failedStep],
  ].filter(Boolean);
  return parts.length === 0 ? EPHEMERAL_FAILURE_FALLBACK : parts.join(' · ');
}

function failureNote(child: EphemeralChild): EphemeralChildNote | null {
  if (child.phase === 'failed') {
    return {
      kind: 'failure',
      testId: 'ephemeral-child-failure',
      text: setupFailureText(child),
    };
  }
  if (child.phase === 'delete-failed') {
    return {
      kind: 'failure',
      testId: 'ephemeral-child-failure',
      text: lookupDeleteFailure(child.deleteError),
    };
  }
  return null;
}

function credentialWarningNote(child: EphemeralChild): EphemeralChildNote | null {
  if (
    (child.phase === 'starting' || child.phase === 'ready') &&
    child.credentialWarning !== undefined
  ) {
    return {
      kind: 'warning',
      testId: 'ephemeral-child-credential-warning',
      text: EPHEMERAL_CREDENTIAL_WARNING_LABELS[child.credentialWarning],
    };
  }
  return null;
}

function phaseNote(child: EphemeralChild): EphemeralChildNote | null {
  return failureNote(child) ?? credentialWarningNote(child);
}

function cleanupNote(child: EphemeralChild): EphemeralChildNote | null {
  if (child.cleanupState === 'pending') {
    return {
      kind: 'cleanup',
      testId: 'ephemeral-child-cleanup',
      cleanupState: 'pending',
      text: EPHEMERAL_CLEANUP_COPY.pending,
    };
  }
  if (child.cleanupState === 'failed') {
    return {
      kind: 'cleanup',
      testId: 'ephemeral-child-cleanup',
      cleanupState: 'failed',
      text: lookupCleanupFailure(child.deleteError),
    };
  }
  return null;
}

/** Openable phases: preparing, starting, failed and ready. */
function isOpenablePhase(child: Pick<EphemeralChild, 'phase'>): boolean {
  return child.phase !== 'deleting' && child.phase !== 'delete-failed';
}

/** A child is navigable when it is completed or in an openable phase. */
export function isEphemeralChildNavigable(
  child: Pick<EphemeralChild, 'completed' | 'phase'>
): boolean {
  return child.completed || isOpenablePhase(child);
}

function wordClassName(child: EphemeralChild, completed: boolean): string {
  const classes = {
    preparing: 'text-chatroom-text-muted',
    starting: 'text-chatroom-text-muted',
    ready: 'text-chatroom-text-muted',
    failed: 'text-chatroom-status-error',
    deleting: 'text-chatroom-status-warning',
    'delete-failed': 'text-chatroom-status-error',
  };
  return completed ? 'text-chatroom-text-muted' : classes[child.phase];
}

/**
 * The one row rule. `completed` is read first: a completed child with a queued
 * cleanup still reports a delete phase, so a phase-first row would show
 * `Delete failed` and offer a delete retry.
 */
// fallow-ignore-next-line complexity
export function getEphemeralChildRowModel(
  child: EphemeralChild,
  activityStatus: ChatroomActivityStatus | undefined,
  privacyModeActive: boolean,
  parentDisplayName?: string | undefined
): EphemeralChildRowModel {
  const name = resolveEphemeralChildDisplayName(
    {
      name: child.name,
      branch: child.branch,
      rememberedBranch: child.rememberedBranch,
      effectiveSensitive: child.effectiveSensitive,
      missingParent: child.missingParent,
      parentDisplayName,
    },
    privacyModeActive
  );
  const completed = child.completed;
  const word = completed ? EPHEMERAL_COMPLETED_LABEL : phaseWord(child);
  const note = completed ? cleanupNote(child) : phaseNote(child);
  const normalItems = !completed && child.phase !== 'deleting' && child.phase !== 'delete-failed';
  const canRetryCleanup = completed && child.cleanupState === 'failed';
  // Completed rows keep the sensitive item. Non-completed deleting rows keep no menu at all.
  const canMarkSensitive = completed || normalItems;
  // Rename would change nothing while the row shows the composed name.
  const canRename = canMarkSensitive && !name.composed;
  const menu = {
    canToggleRead: normalItems,
    canComplete: normalItems,
    canRetryCleanup,
    canMarkSensitive,
    canRename,
  };

  return {
    completed,
    displayName: name.displayName,
    branch: getEphemeralChildBranch(child, privacyModeActive),
    // An completed child keeps its history readable, so it stays openable.
    navigable: isEphemeralChildNavigable(child),
    indicatorClassName: completed ? MUTED : phaseIndicator(child, activityStatus),
    word,
    wordClassName: wordClassName(child, completed),
    note,
    showAgentControls: !completed && child.phase === 'ready',
    showRetrySetup: !completed && child.phase === 'failed',
    showRetryDelete: !completed && child.phase === 'delete-failed',
    menu,
    // One rule: a row has a menu when at least one item exists.
    hasMenu:
      menu.canToggleRead ||
      menu.canComplete ||
      menu.canRetryCleanup ||
      menu.canMarkSensitive ||
      menu.canRename,
  };
}

/** Active children come first; both groups keep their order from the query. */
export function orderEphemeralChildren(children: readonly EphemeralChild[]): EphemeralChild[] {
  return [
    ...children.filter((child) => !child.completed),
    ...children.filter((child) => child.completed),
  ];
}

export interface EphemeralListingSplit<T extends EphemeralChild = EphemeralChild> {
  /** Active children that may render as listing rows, in query order. */
  rows: T[];
  /** Completed children whose workspace cleanup failed, in query order. */
  cleanupRecovery: T[];
}

/**
 * The one listing visibility rule. An completed child never renders as a row.
 * An completed child with a failed cleanup stays actionable in the recovery list.
 * Both groups keep the order the query returned and the input element type.
 */
export function splitEphemeralListing<T extends EphemeralChild>(
  children: readonly T[]
): EphemeralListingSplit<T> {
  return {
    rows: children.filter((child) => !child.completed),
    cleanupRecovery: children.filter((child) => child.completed && child.cleanupState === 'failed'),
  };
}
