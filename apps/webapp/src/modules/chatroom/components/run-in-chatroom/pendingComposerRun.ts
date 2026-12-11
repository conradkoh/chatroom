/**
 * Defer a draft backlog attachment and the destination view until the target
 * composer is visible.
 *
 * The run carries its destination chatroom. A mounted composer for that room
 * consumes it at once, so a run into the current room needs no remount. A run
 * into another room leaves it for the destination composer. The dashboard
 * peeks at the view intent without clearing it, so the messages view mounts
 * the composer before the first paint.
 */

import type { Id } from '@workspace/backend/convex/_generated/dataModel';

import type { BacklogAttachment } from '../../attachments';

export interface PendingComposerRun {
  /** The chatroom whose composer must take the attachment. */
  chatroomId: Id<'chatroom_rooms'>;
  attachment: BacklogAttachment;
  /** The composer is mounted only in the messages view; switch before paint. */
  view: 'messages';
}

type Listener = () => void;

let pending: PendingComposerRun | null = null;
const listeners = new Set<Listener>();

/** Call before `router.push` when a run must attach an item in the destination composer. */
export function requestComposerRunAfterNavigation(run: PendingComposerRun): void {
  pending = run;
  for (const listener of listeners) listener();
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

/** Notifies a mounted composer or dashboard when a run targets its chatroom. */
export function subscribePendingComposerRun(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Test helper only. */
// fallow-ignore-next-line unused-export
export function resetPendingComposerRunForTests(): void {
  pending = null;
  listeners.clear();
}
