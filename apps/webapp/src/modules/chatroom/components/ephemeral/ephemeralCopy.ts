/**
 * The one source of ephemeral-chatroom copy.
 *
 * The palette row, the nested sidebar row and (from slice 6) the setup progress
 * view read these strings. Slice 6's `runInChatroomCopy` re-exports the step and
 * category labels from here so the two surfaces cannot drift.
 */

import type {
  EphemeralCredentialWarning,
  EphemeralStartError,
  EphemeralStartStepId,
} from '@workspace/backend/src/domain/entities/ephemeral-start';
import type { EphemeralEligibilityReason } from '@workspace/backend/src/domain/usecase/chatroom/ephemeral-eligibility';

export const NEW_EPHEMERAL_CHATROOM_LABEL = 'New Ephemeral Chatroom';

export const EPHEMERAL_GROUP_LABEL = 'Ephemeral chatrooms';

/** Shown when a child has no name yet, so a row never renders an empty label. */
export const EPHEMERAL_CHILD_FALLBACK_NAME = 'Ephemeral chatroom';

/** The five non-`not-main` eligibility reasons and their one-line palette text. */
export const ELIGIBILITY_REASON_LABELS: Record<
  Exclude<EphemeralEligibilityReason, 'not-main'>,
  string
> = {
  'workspace-missing': 'This chatroom has no workspace to copy.',
  'host-offline': 'The workspace host is offline.',
  'host-unbound': 'The workspace host does not report its machine id.',
  'docker-unknown': 'Checking Docker on the workspace host.',
  'docker-unavailable': 'Docker is not available on the workspace host.',
};

/** The eleven failure categories: the two workspace ones and slice 4's nine. */
export const EPHEMERAL_ERROR_LABELS: Record<EphemeralStartError, string> = {
  'workspace-missing': 'Workspace not found',
  'workspace-copy-failed': 'Workspace copy failed',
  'no-host': 'No host connected',
  'host-lost': 'Host lost',
  'setup-timeout': 'Setup timed out',
  'image-unavailable': 'Image unavailable',
  'docker-unavailable': 'Docker unavailable',
  'credential-failed': 'Credential failed',
  'channel-failed': 'Command channel failed',
  'registration-failed': 'Daemon registration failed',
  'credential-revoked': 'Credential revoked',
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

/** The six setup step labels, in the create-core order. */
export const EPHEMERAL_STEP_LABELS: Record<EphemeralStartStepId, string> = {
  'claim-host': 'Claim a host',
  'prepare-image': 'Prepare the image',
  'deliver-credentials': 'Mint and deliver credentials',
  'create-machine': 'Create and start the machine',
  'open-channel': 'Open the command channel',
  'register-daemon': 'Register the daemon',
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

export const EPHEMERAL_ARCHIVED_LABEL = 'Archived';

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

/** One muted line under an archived child while its machine cleanup runs or fails. */
export const EPHEMERAL_CLEANUP_COPY = {
  pending: 'Removing the ephemeral machine…',
  failedOffline: 'The machine was not removed. The host is offline.',
  failedLost: 'The machine was not removed. The host stopped responding.',
  failedFallback: 'The machine was not removed.',
} as const;

/** One host code, never display text. */
export function lookupCleanupFailure(reason: string | undefined): string {
  if (reason === 'host-offline') return EPHEMERAL_CLEANUP_COPY.failedOffline;
  if (reason === 'host-lost') return EPHEMERAL_CLEANUP_COPY.failedLost;
  return EPHEMERAL_CLEANUP_COPY.failedFallback;
}

/** The parent-level recovery block for archived children whose machine cleanup failed. */
export const EPHEMERAL_CLEANUP_RECOVERY = {
  heading: 'Machine cleanup failed',
  groupLabel: 'Failed machine cleanup',
} as const;

/** The one child menu item that is not a normal room item. */
export const EPHEMERAL_CLEANUP_RETRY_LABEL = 'Retry machine cleanup';

/** Inline reports, shown under the child row. */
export const EPHEMERAL_CHILD_FEEDBACK = {
  readStatusFailed: 'Could not update the read status. Try again.',
  cleanupRetryFailed: 'Could not retry the machine cleanup. Try again.',
  setupRetryFailed: 'Could not retry the setup. Try again.',
  deleteRetryFailed: 'Could not retry the delete. Try again.',
} as const;

/** Recovery actions only. The row no longer offers delete. */
export const CHILD_ACTIONS = {
  retrySetup: 'Retry setup',
  retryDelete: 'Retry delete',
} as const;

/** The child archive confirmation. Four facts, no impacts query and no Completed-tab move. */
export const EPHEMERAL_ARCHIVE_CONFIRM = {
  title: 'Archive this ephemeral chatroom?',
  facts: [
    'Running agents and command runs stop. In-flight work is lost.',
    'Its ephemeral machine and copied workspace are removed.',
    'The chatroom leaves the list. Its history stays readable at its direct link.',
    'It is not moved to the Completed tab.',
  ],
  cancelled: 'Cancel',
  confirm: 'Archive',
  busy: 'Archiving...',
  failed: 'Could not archive this chatroom. Try again.',
} as const;

export const CREATE_FAILED_COPY = 'Could not create the ephemeral chatroom. Try again.';

/** The mobile sheet copy. `title` reuses the group label so both surfaces read the same name. */
export const EPHEMERAL_LISTING = {
  entry: 'View Ephemeral Chatrooms',
  title: EPHEMERAL_GROUP_LABEL,
  close: 'Close',
  loading: 'Loading ephemeral chatrooms',
  empty: 'No ephemeral chatrooms yet.',
  emptyHint: 'Run New Ephemeral Chatroom from the Command Palette.',
  error: 'Could not load ephemeral chatrooms.',
  errorHint: 'Check your connection and try again.',
  retry: 'Try again',
} as const;
