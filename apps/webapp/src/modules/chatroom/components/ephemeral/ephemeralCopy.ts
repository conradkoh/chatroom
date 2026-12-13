/**
 * The one source of ephemeral-chatroom copy.
 *
 * The palette row, the nested sidebar row and (from slice 6) the setup progress
 * view read these strings. Slice 6's `runInChatroomCopy` re-exports the step and
 * category labels from here so the two surfaces cannot drift.
 */

import type {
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

/** The six setup step labels, in the create-core order. */
export const EPHEMERAL_STEP_LABELS: Record<EphemeralStartStepId, string> = {
  'claim-host': 'Claim a host',
  'prepare-image': 'Prepare the image',
  'deliver-credentials': 'Mint and deliver credentials',
  'create-machine': 'Create and start the machine',
  'open-channel': 'Open the command channel',
  'register-daemon': 'Register the daemon',
};

/** The one word each nested row shows. */
export const EPHEMERAL_STATE_LABELS = {
  preparing: 'Preparing',
  starting: 'Starting',
  ready: 'Ready',
  failed: 'Failed',
  deleting: 'Deleting',
  'delete-failed': 'Delete failed',
} as const;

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

export const CHILD_ACTIONS = {
  retrySetup: 'Retry setup',
  retryDelete: 'Retry delete',
  delete: 'Delete ephemeral chatroom',
} as const;

export const DELETE_CONFIRM = {
  title: 'Delete ephemeral chatroom?',
  body: 'Its machine and copied workspace are removed from the host. This cannot be undone.',
  cancel: 'Cancel',
  confirm: 'Delete chatroom',
} as const;

/** The child archive confirmation. Four facts, no impacts query and no Completed-tab move. */
export const EPHEMERAL_ARCHIVE_CONFIRM = {
  title: 'Archive this ephemeral chatroom?',
  facts: [
    'Running agents and command runs stop. In-flight work is lost.',
    'Its ephemeral machine and copied workspace are removed.',
    'The chatroom stays in the list as archived, with its history.',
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
