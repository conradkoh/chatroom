'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import { useSessionMutation } from 'convex-helpers/react/sessions';
import { RotateCcw, Trash2 } from 'lucide-react';
import { useCallback, useId, useRef, useState, type RefObject } from 'react';

import { createChatroomSelectKeyDown } from '../chatroom-select-keydown';
import {
  CHILD_ACTIONS,
  DELETE_CONFIRM,
  EPHEMERAL_CHILD_FALLBACK_NAME,
  EPHEMERAL_CREDENTIAL_WARNING_LABELS,
  EPHEMERAL_ERROR_LABELS,
  EPHEMERAL_STATE_LABELS,
  EPHEMERAL_STEP_LABELS,
  lookupDeleteFailure,
} from './ephemeralCopy';
import type { EphemeralChild } from './types';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

/**
 * Class-only density map. Behaviour is identical in both densities, so no phase
 * rule can drift between the sidebar row and the mobile sheet row.
 */
const DENSITY = {
  nested: {
    row: 'group/child pl-3 pr-3 py-1.5 flex items-center gap-2 border-b border-chatroom-border',
    name: 'min-w-0 flex-1 truncate text-[11px] font-bold uppercase tracking-wide text-chatroom-text-primary',
    state: 'flex-shrink-0 text-[9px] font-bold uppercase tracking-wide',
    action:
      'flex h-5 w-5 shrink-0 items-center justify-center text-chatroom-text-muted transition-colors hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary',
    failure:
      'pl-3 pr-3 pb-1.5 text-[9px] uppercase tracking-wide text-chatroom-text-muted truncate',
    icon: 12,
  },
  panel: {
    row: 'group/child flex min-h-14 items-center gap-3 border-b border-chatroom-border px-4 py-2',
    name: 'min-w-0 flex-1 truncate text-[13px] font-bold text-chatroom-text-primary',
    state: 'shrink-0 text-[10px] font-bold uppercase tracking-wide',
    action:
      'flex h-11 w-11 shrink-0 items-center justify-center text-chatroom-text-muted transition-colors hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary',
    failure: 'px-4 pb-2 text-[11px] leading-snug text-chatroom-text-muted line-clamp-2',
    icon: 16,
  },
} as const;

export type EphemeralChildRowDensity = 'nested' | 'panel';

const INDICATOR = {
  preparing: 'bg-chatroom-status-info animate-chatroom-status-pulse',
  starting: 'bg-chatroom-status-info animate-chatroom-status-pulse',
  ready: 'bg-chatroom-status-success',
  failed: 'bg-chatroom-status-error',
  deleting: 'bg-chatroom-status-warning animate-chatroom-status-pulse',
  'delete-failed': 'bg-chatroom-status-error',
} as const;

const STATE_WORD = {
  preparing: 'text-chatroom-text-muted',
  starting: 'text-chatroom-text-muted',
  ready: 'text-chatroom-text-muted',
  failed: 'text-chatroom-status-error',
  deleting: 'text-chatroom-status-warning',
  'delete-failed': 'text-chatroom-status-error',
} as const;

/**
 * One nested child under its parent row.
 *
 * A ready child is the only navigable phase. The delete action sits outside the
 * navigable region, so it can never open the chatroom. Delete always confirms
 * first; a delete that already failed retries through the same delete mutation,
 * because the backend treats a call on a failed delete as the explicit retry.
 */
// fallow-ignore-next-line complexity
export function EphemeralChildRow({
  child,
  onOpen,
  finalFocus,
  density = 'nested',
}: {
  child: EphemeralChild;
  onOpen: () => void;
  /**
   * The element that receives focus when the confirm dialog closes after a
   * confirmed delete. The dialog restores its own focus on close, so the target
   * is handed to it instead of focused from the mutation.
   */
  finalFocus?: RefObject<HTMLElement | null> | undefined;
  /** `nested` is the sidebar row. `panel` is the mobile sheet row: 56px tall, 44px actions. */
  density?: EphemeralChildRowDensity;
}) {
  const styles = DENSITY[density];
  const [confirmOpen, setConfirmOpen] = useState(false);
  // The dialog restores focus on every close, including Cancel. Only a confirmed
  // delete redirects that restore to `finalFocus`.
  const deleteConfirmedRef = useRef(false);
  const retrySetup = useSessionMutation(api.chatrooms.retryEphemeralChatroom);
  const deleteChild = useSessionMutation(api.chatrooms.deleteEphemeralChatroom);

  const name = child.name || EPHEMERAL_CHILD_FALLBACK_NAME;
  const navigable = child.phase === 'ready';
  const failed = child.phase === 'failed';
  const deleteFailed = child.phase === 'delete-failed';
  const showRetry = failed || deleteFailed;
  const showDelete = failed || deleteFailed || navigable;

  const failureLine = failed
    ? [
        child.errorCategory && EPHEMERAL_ERROR_LABELS[child.errorCategory],
        child.failedStep && EPHEMERAL_STEP_LABELS[child.failedStep],
      ]
        .filter(Boolean)
        .join(' · ')
    : deleteFailed
      ? lookupDeleteFailure(child.deleteError)
      : null;

  const warningId = useId();

  // One line owns the metadata slot. A failed or delete-failed row shows its own
  // reason instead, so a row can never carry two lines.
  const credentialLine =
    !failureLine &&
    (child.phase === 'starting' || child.phase === 'ready') &&
    child.credentialWarning !== undefined
      ? EPHEMERAL_CREDENTIAL_WARNING_LABELS[child.credentialWarning]
      : null;

  const handleRetry = useCallback(() => {
    // A failed setup starts one new request for the same child. A failed delete
    // is retried through the delete mutation, which resets the host request.
    if (failed) void retrySetup({ chatroomId: child.chatroomId });
    else void deleteChild({ chatroomId: child.chatroomId });
  }, [child.chatroomId, deleteChild, failed, retrySetup]);

  const handleDeleteConfirm = useCallback(() => {
    deleteConfirmedRef.current = true;
    setConfirmOpen(false);
    // The child's own phase reports a host-side delete failure.
    void deleteChild({ chatroomId: child.chatroomId }).catch(() => {});
  }, [child.chatroomId, deleteChild]);

  const handleConfirmOpenChange = useCallback((open: boolean) => {
    if (open) deleteConfirmedRef.current = false;
    setConfirmOpen(open);
  }, []);

  // `null` keeps the dialog's own restore, so a cancel returns to the trash button.
  const resolveFinalFocus = useCallback(
    () => (deleteConfirmedRef.current ? (finalFocus?.current ?? null) : null),
    [finalFocus]
  );

  return (
    <>
      <div
        data-testid="ephemeral-child-row"
        data-chatroom-id={child.chatroomId}
        data-phase={child.phase}
        data-density={density}
      >
        <div className={`${styles.row} ${navigable ? 'hover:bg-chatroom-bg-hover' : ''}`}>
          <span aria-hidden className={`w-1.5 h-1.5 flex-shrink-0 ${INDICATOR[child.phase]}`} />
          {/* The activatable region ends before the actions, so delete can never navigate. */}
          <div
            role={navigable ? 'button' : undefined}
            tabIndex={navigable ? 0 : undefined}
            aria-label={navigable ? name : undefined}
            aria-describedby={navigable && credentialLine ? warningId : undefined}
            onClick={navigable ? onOpen : undefined}
            onKeyDown={navigable ? createChatroomSelectKeyDown(onOpen) : undefined}
            className={`flex min-w-0 flex-1 items-center gap-2 ${navigable ? 'cursor-pointer' : ''}`}
          >
            <span className={styles.name}>{name}</span>
            <span
              data-testid="ephemeral-child-state"
              className={`${styles.state} ${STATE_WORD[child.phase]}`}
            >
              {EPHEMERAL_STATE_LABELS[child.phase]}
            </span>
          </div>
          {showDelete && (
            <span className="flex flex-shrink-0 items-center gap-0.5">
              {showRetry && (
                <button
                  type="button"
                  title={failed ? CHILD_ACTIONS.retrySetup : CHILD_ACTIONS.retryDelete}
                  aria-label={failed ? CHILD_ACTIONS.retrySetup : CHILD_ACTIONS.retryDelete}
                  onClick={handleRetry}
                  className={styles.action}
                >
                  <RotateCcw size={styles.icon} />
                </button>
              )}
              <button
                type="button"
                title={CHILD_ACTIONS.delete}
                aria-label={CHILD_ACTIONS.delete}
                onClick={() => setConfirmOpen(true)}
                className={`${styles.action} hover:text-chatroom-status-error`}
              >
                <Trash2 size={styles.icon} />
              </button>
            </span>
          )}
        </div>
        {failureLine && (
          <p data-testid="ephemeral-child-failure" className={styles.failure}>
            {failureLine}
          </p>
        )}
        {credentialLine && (
          <p
            id={warningId}
            data-testid="ephemeral-child-credential-warning"
            className={styles.failure}
          >
            {credentialLine}
          </p>
        )}
      </div>

      <AlertDialog open={confirmOpen} onOpenChange={handleConfirmOpenChange}>
        <AlertDialogContent finalFocus={finalFocus ? resolveFinalFocus : undefined}>
          <AlertDialogHeader>
            <AlertDialogTitle>{DELETE_CONFIRM.title}</AlertDialogTitle>
            <AlertDialogDescription>{DELETE_CONFIRM.body}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{DELETE_CONFIRM.cancel}</AlertDialogCancel>
            <AlertDialogAction onClick={handleDeleteConfirm}>
              {DELETE_CONFIRM.confirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
