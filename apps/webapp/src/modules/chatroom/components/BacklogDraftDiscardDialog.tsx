'use client';

import { useCallback, useEffect, useRef, type RefObject } from 'react';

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
import { useOverlayDismissStack } from '@/modules/chatroom/hooks/useOverlayDismissStack';

export interface BacklogDraftDiscardDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  /** Focus target after a dismiss: the footer Discard draft button. */
  finalFocusRef: RefObject<HTMLButtonElement | null>;
}

/**
 * Confirms discarding the Add Backlog Item draft before the text is deleted.
 *
 * A dismiss hands focus back to `finalFocusRef` while this popup is still mounted. The
 * surrounding FixedModal moves focus to its own panel when the focused element disappears,
 * and it repeats that move on the next animation frame. The repeat runs after the popup's
 * `finalFocus` return, so a dismiss that waits for unmount loses focus in a browser.
 */
export function BacklogDraftDiscardDialog({
  open,
  onOpenChange,
  onConfirm,
  finalFocusRef,
}: BacklogDraftDiscardDialogProps) {
  const keepDraftRef = useRef<HTMLButtonElement>(null);
  const confirmedRef = useRef(false);

  // Every open starts unconfirmed.
  useEffect(() => {
    if (open) confirmedRef.current = false;
  }, [open]);

  const dismiss = useCallback(() => {
    // Hand focus over first, so the surrounding modal never sees focus fall to the body.
    finalFocusRef.current?.focus();
    onOpenChange(false);
  }, [finalFocusRef, onOpenChange]);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      // The Discard control also closes this popup. A confirmed close leaves focus alone:
      // the create dialog closes and returns focus to the sidebar.
      if (!nextOpen && !confirmedRef.current) {
        dismiss();
        return;
      }
      onOpenChange(nextOpen);
    },
    [dismiss, onOpenChange]
  );

  const handleConfirm = useCallback(() => {
    confirmedRef.current = true;
    onConfirm();
  }, [onConfirm]);

  // Escape must close only this confirmation, not the create dialog below it.
  useOverlayDismissStack(open, dismiss);

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent
        data-testid="backlog-draft-discard-confirm"
        initialFocus={keepDraftRef}
        finalFocus={finalFocusRef}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Discard draft?</AlertDialogTitle>
          <AlertDialogDescription>
            The text in the editor will be deleted from this chatroom&apos;s draft. This cannot be
            undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel ref={keepDraftRef}>Keep draft</AlertDialogCancel>
          <AlertDialogAction onClick={handleConfirm}>Discard</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
