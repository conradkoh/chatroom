/**
 * The one source of "Run in Chatroom" copy.
 *
 * Step names and failure categories come from the shared ephemeral copy, so the
 * palette, the nested row and this flow cannot drift. Only the strings this
 * flow introduces live here.
 */

import type { EphemeralStartStepState } from '@workspace/backend/src/domain/entities/ephemeral-start';

export {
  EPHEMERAL_ERROR_LABELS as ERROR_CATEGORY_LABELS,
  EPHEMERAL_STEP_LABELS as STEP_LABELS,
} from '../ephemeral/ephemeralCopy';

/** The label the user fixed for the action. */
export const RUN_ACTION_LABEL = 'Run in Chatroom';

/** The one word each setup step shows beside its icon. */
export const STEP_STATE_LABELS: Record<EphemeralStartStepState, string> = {
  pending: 'Pending',
  running: 'In progress',
  succeeded: 'Done',
  failed: 'Failed',
  skipped: 'Skipped',
};

export const PICKER_COPY = {
  heading: RUN_ACTION_LABEL,
  subline: 'Choose where this item runs.',
  currentTag: 'Current',
  cancel: 'Cancel',
  confirm: RUN_ACTION_LABEL,
  emptyTitle: 'No chatroom available',
  emptyBody: 'Create an ephemeral chatroom to run this item.',
  errorTitle: 'Could not load chatrooms',
  errorBody: 'Check your connection and try again.',
  retry: 'Try again',
  createLabel: 'New ephemeral chatroom',
  createBody: 'Creates a disposable chatroom for this item.',
  createNoHost: 'No fleet host is connected. Start the fleet daemon on a host.',
  createCheckingHost: 'Checking for a fleet host…',
  createFailed: 'Could not start setup. Try again.',
  itemGone: 'This item is no longer available to run.',
  chatroomUnavailable: 'That chatroom is no longer available. Choose another.',
} as const;

export const WAITING_COPY = {
  heading: 'Setting up a new chatroom',
  subline: 'This takes a few minutes.',
  note: 'You can close this dialog. Setup continues on the host.',
  close: 'Close',
  tryAgain: 'Try again',
  retryFailed: 'Could not start a new setup. Try again.',
  failedStepPrefix: 'Failed at',
  closeConfirmTitle: 'Close while setup continues?',
  closeConfirmBody:
    'Setup continues on the host, and the chatroom appears in the sidebar when it is ready. This item will not be attached automatically.',
  keepWaiting: 'Keep waiting',
  closeDialog: 'Close dialog',
} as const;

export const COMPOSER_LIMIT_NOTICE =
  'This item was not attached: the composer already holds 10 attachments.';
