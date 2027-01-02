/**
 * The one source of ephemeral-chatroom copy.
 *
 * The palette row, the dialog, the title menu, the sheet footer, the nested
 * sidebar row and (from slice 6) the setup progress view read these strings.
 * Slice 6's `runInChatroomCopy` re-exports the step and category labels from
 * here so the two surfaces cannot drift.
 */

import type {
  EphemeralCredentialWarning,
  EphemeralStartError,
  EphemeralStartStepId,
} from '@workspace/backend/src/domain/entities/ephemeral-start';
import type { EphemeralEligibilityReason } from '@workspace/backend/src/domain/usecase/chatroom/ephemeral-eligibility';

import { CHATROOM_MENU } from '../chatroomMenuCopy';

export const NEW_EPHEMERAL_CHATROOM_LABEL = 'New Ephemeral Chatroom';

/** The New Ephemeral Chatroom dialog. Its failure line is `CREATE_FAILED_COPY` below. */
export const NEW_EPHEMERAL_CHATROOM_DIALOG = {
  title: NEW_EPHEMERAL_CHATROOM_LABEL,
  inputLabel: 'First message',
  placeholder: 'Type the first message...',
  emptyNote:
    'Create Chatroom opens the new chatroom at once. An empty message creates it without a first message.',
  attachLabel: 'Add Attachment',
  attachAriaLabel: 'Add attachment',
  submit: 'Create Chatroom',
  submitting: 'Creating...',
  cancel: 'Cancel',
} as const;

export const EPHEMERAL_GROUP_LABEL = 'Ephemeral chatrooms';

/** Shown when a child has no name yet, so a row never renders an empty label. */
export const EPHEMERAL_CHILD_FALLBACK_NAME = 'Ephemeral chatroom';

/**
 * The one displayed-name delimiter for an ephemeral child name.
 * One space, U+00B7, one space. Matches defaultEphemeralName and TITLE_SEPARATOR.
 */
export const EPHEMERAL_CHILD_NAME_SEPARATOR = ' · ';

/** The branch label for a detached head. Matches WorkspaceBottomBar's branchDisplay. */
export const EPHEMERAL_BRANCH_LABELS = {
  detachedHead: 'detached HEAD',
} as const;

/**
 * The one previous-branch clause. `<current> (previously: <remembered>)`.
 * One space before `(`, one after `:`, `)` at the end. No other punctuation.
 */
export function formatPreviousBranchLabel(branch: string, remembered: string): string {
  return `${branch} (previously: ${remembered})`;
}

/** Shown when a retained request has no active failure category or step label. */
export const EPHEMERAL_FAILURE_FALLBACK = 'Setup failed';
export const EPHEMERAL_STEP_FALLBACK = 'Unknown setup step';

/** The three non-`not-main` eligibility reasons and their one-line palette text. */
export const ELIGIBILITY_REASON_LABELS: Record<
  Exclude<EphemeralEligibilityReason, 'not-main'>,
  string
> = {
  'workspace-missing': 'This chatroom has no workspace to copy.',
  'host-offline': 'The workspace host is offline.',
  'host-unbound': 'The workspace host does not report its machine id.',
};

/** The six failure categories: three time causes and three workspace causes. */
export const EPHEMERAL_ERROR_LABELS: Record<EphemeralStartError, string> = {
  'no-host': 'No host connected',
  'host-lost': 'Host lost',
  'setup-timeout': 'Setup timed out',
  'workspace-missing': 'Workspace not found',
  'workspace-copy-failed': 'Workspace copy failed',
  'workspace-register-failed': 'Workspace registration failed',
};

/**
 * The one muted line a row can show for a host credential fact. Keys are the
 * backend union, so a new code fails compilation until it has copy.
 */
export const EPHEMERAL_CREDENTIAL_WARNING_LABELS: Record<EphemeralCredentialWarning, string> = {
  'git-missing': 'Git is not installed on the host',
  'gh-missing': 'GitHub CLI is not installed on the host',
  'gh-unauthenticated': 'GitHub CLI is not signed in on the host',
  'gh-check-failed': 'Host GitHub sign-in could not be used',
};

/** The three host-only setup step labels, in host execution order. */
export const EPHEMERAL_STEP_LABELS: Record<EphemeralStartStepId, string> = {
  'claim-host': 'Claim a host',
  'copy-workspace': 'Copy the workspace',
  'register-workspace': 'Register the workspace',
};

/**
 * The word each non-ready row shows. A ready row shows no word, like a normal room.
 * The map is deliberately not a `Record<EphemeralSetupPhase, string>`: `phaseWord`
 * narrows `ready` away before it indexes, so a ready label cannot come back.
 */
export const EPHEMERAL_STATE_LABELS = {
  preparing: 'Preparing',
  starting: 'Starting',
  failed: 'Failed',
  deleting: 'Deleting',
  'delete-failed': 'Delete failed',
} as const;

export const EPHEMERAL_COMPLETED_LABEL = 'Completed';

/** Host failure codes only. The row never renders raw host text. */
const DELETE_FAILED_LABELS = {
  'host-offline': 'Host is not connected. Start it, then retry.',
  'host-lost': 'Host stopped responding. Try again.',
  fallback: 'Delete failed. Try again.',
} as const;

/** A host code, never display text. An unknown code falls back to one safe sentence. */
export function lookupDeleteFailure(reason: string | undefined): string {
  if (reason === 'host-offline') return DELETE_FAILED_LABELS['host-offline'];
  if (reason === 'host-lost') return DELETE_FAILED_LABELS['host-lost'];
  return DELETE_FAILED_LABELS.fallback;
}

/** One muted line under a completed child while its workspace cleanup runs or fails. */
export const EPHEMERAL_CLEANUP_COPY = {
  pending: 'Removing the copied workspace…',
  failedOffline: 'The copied workspace was not removed. The host is offline.',
  failedLost: 'The copied workspace was not removed. The host stopped responding.',
  failedFallback: 'The copied workspace was not removed.',
} as const;

/** One host code, never display text. */
export function lookupCleanupFailure(reason: string | undefined): string {
  if (reason === 'host-offline') return EPHEMERAL_CLEANUP_COPY.failedOffline;
  if (reason === 'host-lost') return EPHEMERAL_CLEANUP_COPY.failedLost;
  return EPHEMERAL_CLEANUP_COPY.failedFallback;
}

/** The parent-level recovery block for completed children whose workspace cleanup failed. */
export const EPHEMERAL_CLEANUP_RECOVERY = {
  heading: 'Workspace cleanup failed',
  groupLabel: 'Failed workspace cleanup',
} as const;

/** The one child menu item that is not a normal room item. */
export const EPHEMERAL_CLEANUP_RETRY_LABEL = 'Retry workspace cleanup';

/** Inline reports, shown under the child row. */
export const EPHEMERAL_CHILD_FEEDBACK = {
  readStatusFailed: 'Could not update the read status. Try again.',
  cleanupRetryFailed: 'Could not retry the workspace cleanup. Try again.',
  setupRetryFailed: 'Could not retry the setup. Try again.',
  deleteRetryFailed: 'Could not retry the delete. Try again.',
} as const;

/** Recovery actions only. The row no longer offers delete. */
export const CHILD_ACTIONS = {
  retrySetup: 'Retry setup',
  retryDelete: 'Retry delete',
} as const;

/** The child completion confirmation. Four facts, no impacts query and no Completed-tab move. */
export const EPHEMERAL_COMPLETE_CONFIRM = {
  title: 'Mark this ephemeral chatroom as complete?',
  facts: [
    'Running agents and command runs stop. In-flight work is lost.',
    'Its copied workspace is removed.',
    'The chatroom leaves the list. Its history stays readable at its direct link.',
    'It is not moved to the Completed tab.',
  ],
  cancelled: 'Cancel',
  confirm: CHATROOM_MENU.complete,
  busy: 'Marking as complete...',
  failed: 'Could not mark this chatroom as complete. Try again.',
} as const;

/** The fallback copy for a rejected create. `createFailureMessage` and the copy test read it. */
// fallow-ignore-next-line unused-export
export const CREATE_FAILED_COPY = 'Could not create the ephemeral chatroom. Try again.';

/** The two create-time choices in the New Ephemeral Chatroom dialog. */
export const EPHEMERAL_CREATE_CHOICES = {
  teamLabel: 'Team',
  presetLabel: 'Model preset',
  inherit: 'Inherit from parent',
  none: 'No preset',
  /** Prefix of the muted second line of the team inherit row. */
  parentTeamPrefix: 'Parent: ',
  /** Prefix of the muted second line of the preset inherit row. */
  parentPresetPrefix: 'Parent: ',
  /** Second line of the preset inherit row when the parent has no fitting preset. */
  parentNoPreset: 'Parent has no preset',
  /** Trigger value while the preset options read for the current team choice is pending. */
  loadingPresets: 'Loading presets...',
  /** aria-label of the placeholder shown while the eligibility read loads. */
  loadingChoices: 'Loading chatroom options',
  /** Note in the preset panel when the owner has no preset for this team kind and machine. */
  noPresets: 'No saved presets for this team.',
  /** Note in the preset panel when the search matches no named preset. */
  noPresetMatch: 'No presets match.',
  /** Note in the preset panel when the listing is unavailable. */
  presetsUnavailable: 'Presets are unavailable for this chatroom.',
  searchPlaceholder: 'Search presets...',
} as const;

/** Field-level create failures. Branch on `code` and `fields`, never on message text. */
// fallow-ignore-next-line unused-export
export const EPHEMERAL_CREATE_FIELD_COPY = {
  agentModelPresetId: 'That model preset is not available. Choose another preset and try again.',
  teamPresetId: 'That team is not available. Choose another team and try again.',
} as const;

function isErrorRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** The one copy for a rejected create. `fields` picks the field line; anything else is the fallback. */
// fallow-ignore-next-line complexity
export function createFailureMessage(error: unknown): string {
  const data = isErrorRecord(error) ? error.data : undefined;
  if (!isErrorRecord(data) || data.code !== 'VALIDATION_ERROR') return CREATE_FAILED_COPY;
  const fields = Array.isArray(data.fields) ? data.fields : [];
  if (fields.includes('agentModelPresetId')) return EPHEMERAL_CREATE_FIELD_COPY.agentModelPresetId;
  if (fields.includes('teamPresetId')) return EPHEMERAL_CREATE_FIELD_COPY.teamPresetId;
  return CREATE_FAILED_COPY;
}

/** The mobile sheet copy. `title` reuses the group label so both surfaces read the same name. */
export const EPHEMERAL_LISTING = {
  entry: 'View Ephemeral Chatrooms',
  title: EPHEMERAL_GROUP_LABEL,
  close: 'Close',
  loading: 'Loading ephemeral chatrooms',
  empty: 'No ephemeral chatrooms yet.',
  emptyHint: 'Tap New Ephemeral Chatroom to start one.',
  error: 'Could not load ephemeral chatrooms.',
  errorHint: 'Check your connection and try again.',
  retry: 'Try again',
} as const;
