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
  subline: 'Run this item in a new ephemeral chatroom or an existing one.',
  newChatroomLabel: 'Run in a new ephemeral chatroom',
  newChatroomBody: 'Starts a new ephemeral chatroom and runs this item there.',
  newChatroomCheckingHost: 'Checking for a workspace host…',
  newChatroomNoHost: 'No workspace host is connected. Start the chatroom daemon on a host.',
  newChatroomStarting: 'Starting setup…',
  existingHeading: 'Existing ephemeral chatrooms',
  existingEmptyTitle: 'No existing ephemeral chatrooms',
  existingEmptyBody: 'Start a new ephemeral chatroom to run this item.',
  childReadyLabel: 'Ready',
  hiddenTargets: 'Failed, deleting, and completed ephemeral chatrooms are not listed.',
  loadingLabel: 'Loading existing ephemeral chatrooms',
  listErrorTitle: 'Could not load existing ephemeral chatrooms',
  listErrorBody: 'Check your connection and try again.',
  pickerLoadErrorTitle: 'Could not load the Run in Chatroom options',
  pickerLoadErrorBody: 'Check your connection and try again.',
  retry: 'Try again',
  cancel: 'Cancel',
  runSelected: 'Run in the selected chatroom',
  running: 'Running…',
  noSelectionHint: 'Select an existing chatroom to run this item there.',
  noteChildReady: 'Sends this item to the selected chatroom immediately.',
  noteChildWaiting: 'Queues this item. It sends automatically when setup finishes.',
  itemGone: 'This item is no longer available to run.',
  chatroomUnavailable: 'That chatroom is no longer available. Choose another.',
  ephemeralRunFailed: 'Could not run this item. Try again.',
  createFailed: 'Could not start setup. Try again.',
} as const;

/** The word a child row shows. `ready` has no entry in EPHEMERAL_STATE_LABELS. */
export function runTargetPhaseWord(phase: EphemeralRunTargetPhase): string {
  return phase === 'ready' ? PICKER_COPY.childReadyLabel : EPHEMERAL_STATE_LABELS[phase];
}

/** Copy for a failed setup-progress read. Shared by the dialog fallback and the header. */
export const PROGRESS_FALLBACK_COPY = {
  title: 'Could not load setup progress',
  body: 'Check your connection and try again.',
  retry: 'Try again',
} as const;

export const WAITING_COPY = {
  heading: 'Setting up a new chatroom',
  subline: 'This takes a few minutes.',
  note: 'You can close this dialog. When setup finishes, the agents start and receive this item automatically.',
  close: 'Close',
  tryAgain: 'Try again',
  retryFailed: 'Could not start a new setup. Try again.',
  failedStepPrefix: 'Failed at',
} as const;
