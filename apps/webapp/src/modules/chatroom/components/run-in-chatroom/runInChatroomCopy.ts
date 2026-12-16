/**
 * The one source of "Run in Chatroom" copy.
 *
 * Step names and failure categories come from the shared ephemeral copy, so the
 * palette, the nested row and this flow cannot drift. Only the strings this
 * flow introduces live here.
 */

import type { EphemeralRunTargetPhase } from '@workspace/backend/src/domain/entities/ephemeral-run';
import type { EphemeralStartStepState } from '@workspace/backend/src/domain/entities/ephemeral-start';

import { EPHEMERAL_STATE_LABELS } from '../ephemeral/ephemeralCopy';

export {
  EPHEMERAL_ERROR_LABELS as ERROR_CATEGORY_LABELS,
  EPHEMERAL_FAILURE_FALLBACK as ERROR_CATEGORY_FALLBACK,
  EPHEMERAL_STEP_FALLBACK as STEP_FALLBACK,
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
  ephemeralKindTag: 'Ephemeral',
  childReadyLabel: 'Ready',
  cancel: 'Cancel',
  confirm: RUN_ACTION_LABEL,
  running: 'Running…',
  emptyTitle: 'No chatroom available',
  emptyBody: 'Create an ephemeral chatroom to run this item.',
  hiddenTargets: 'Failed and archived ephemeral chatrooms are not listed.',
  noteMain: 'Opens the composer with this item attached. Nothing is sent.',
  noteChildReady: 'Sends this item now. It starts the agents from the main chatroom configuration.',
  noteChildWaiting: 'Queues this item. Setup continues, then the agents start and receive it.',
  errorTitle: 'Could not load chatrooms',
  errorBody: 'Check your connection and try again.',
  retry: 'Try again',
  createLabel: 'New ephemeral chatroom',
  createBody: 'Creates a disposable chatroom for this item.',
  createNoHost: 'No workspace host is connected. Start the chatroom daemon on a host.',
  createCheckingHost: 'Checking for a workspace host…',
  createFailed: 'Could not start setup. Try again.',
  itemGone: 'This item is no longer available to run.',
  chatroomUnavailable: 'That chatroom is no longer available. Choose another.',
  ephemeralRunFailed: 'Could not run this item. Try again.',
} as const;

/** The word a child row shows. `ready` has no entry in EPHEMERAL_STATE_LABELS. */
export function runTargetPhaseWord(phase: EphemeralRunTargetPhase): string {
  return phase === 'ready' ? PICKER_COPY.childReadyLabel : EPHEMERAL_STATE_LABELS[phase];
}

export const WAITING_COPY = {
  heading: 'Setting up a new chatroom',
  subline: 'This takes a few minutes.',
  note: 'You can close this dialog. When setup finishes, the agents start and receive this item automatically.',
  close: 'Close',
  tryAgain: 'Try again',
  retryFailed: 'Could not start a new setup. Try again.',
  failedStepPrefix: 'Failed at',
  closeConfirmTitle: 'Close while setup continues?',
  closeConfirmBody:
    'Setup continues on the host. When it finishes, the agents start and receive this item automatically.',
  keepWaiting: 'Keep waiting',
  closeDialog: 'Close dialog',
} as const;

export const COMPOSER_LIMIT_NOTICE =
  'This item was not attached: the composer already holds 10 attachments.';
