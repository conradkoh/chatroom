/**
 * Defer a draft backlog attachment and the destination view until the target
 * composer mounts after chatroom navigation.
 *
 * The dashboard peeks at the view intent without clearing it, so the composer
 * is mounted in the messages view before the first paint. The composer takes
 * the payload once, so a second navigation never double-attaches.
 */

import type { BacklogAttachment } from '../../attachments';

export interface PendingComposerRun {
  attachment: BacklogAttachment;
  /** The composer is mounted only in the messages view; switch before paint. */
  view: 'messages';
}

let pending: PendingComposerRun | null = null;

/** Call before `router.push` when a run must attach an item in the destination composer. */
export function requestComposerRunAfterNavigation(run: PendingComposerRun): void {
  pending = run;
}

/** Read the payload without consuming it. The destination dashboard reads the view intent. */
export function peekPendingComposerRun(): PendingComposerRun | null {
  return pending;
}

/** Returns the payload once, then clears. Called by the destination composer. */
export function takePendingComposerRun(): PendingComposerRun | null {
  const value = pending;
  pending = null;
  return value;
}

/** Test helper only. */
// fallow-ignore-next-line unused-export
export function resetPendingComposerRunForTests(): void {
  pending = null;
}
