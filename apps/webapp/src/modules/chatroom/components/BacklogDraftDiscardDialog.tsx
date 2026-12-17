'use client';

import { useRef, type RefObject } from 'react';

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
  /** Focus target after the confirmation closes: the footer Discard draft button. */
  finalFocusRef: RefObject<HTMLButtonElement | null>;
}

/** Confirms discarding the Add Backlog Item draft before the text is deleted. */
export function BacklogDraftDiscardDialog({
  open,
  onOpenChange,
  onConfirm,
  finalFocusRef,
}: BacklogDraftDiscardDialogProps) {
  const keepDraftRef = useRef<HTMLButtonElement>(null);

  // Escape must close only this confirmation, not the create dialog below it.
  useOverlayDismissStack(open, () => onOpenChange(false));

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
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
          <AlertDialogAction onClick={onConfirm}>Discard</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
