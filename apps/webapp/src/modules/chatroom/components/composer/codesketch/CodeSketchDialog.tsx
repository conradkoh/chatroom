'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useCallback, useEffect, useRef, useState } from 'react';

import { CodeSketchDraftList } from './CodeSketchDraftList';
import {
  CodeSketchEditor,
  codesketchAttachRefusalMessage,
  type CodeSketchAttachDraft,
} from './CodeSketchEditor';

import { Dialog, DialogContent } from '@/components/ui/dialog';

export type CodeSketchDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAttach: (draft: CodeSketchAttachDraft) => boolean;
};

export function CodeSketchDialog({ open, onOpenChange, onAttach }: CodeSketchDialogProps) {
  const [screen, setScreen] = useState<'list' | 'editor'>('list');
  const [openedDraftId, setOpenedDraftId] = useState<Id<'chatroom_codesketchDrafts'> | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);
  const requestDismissRef = useRef<() => void>(() => onOpenChange(false));

  // Closing the dialog for any reason returns the next open to the draft list.
  // The editor dismiss flow decides when a close may happen; this only resets after `open` is false.
  useResetOnClose(open, () => {
    setScreen('list');
    setOpenedDraftId(null);
    setAttachError(null);
  });
  useEffect(() => {
    if (!open) requestDismissRef.current = () => onOpenChange(false);
  }, [open, onOpenChange]);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen) onOpenChange(true);
      else requestDismissRef.current();
    },
    [onOpenChange]
  );

  const openDraft = (draftId: Id<'chatroom_codesketchDrafts'>) => {
    setAttachError(null);
    setOpenedDraftId(draftId);
    setScreen('editor');
  };

  const handleAttach = useCallback(
    (draft: CodeSketchAttachDraft): boolean => {
      const ok = onAttach(draft);
      if (!ok) {
        setAttachError(codesketchAttachRefusalMessage);
        return false;
      }
      setAttachError(null);
      return true;
    },
    [onAttach]
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        floating
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          requestDismissRef.current();
        }}
        className="flex h-[min(90dvh,760px)] w-[calc(100vw-1rem)] max-w-[1100px] flex-col gap-0 p-0 sm:h-[min(85dvh,760px)] sm:w-[min(92vw,1100px)] lg:h-[calc(100dvh-2rem)] lg:w-[calc(100vw-2rem)] lg:max-w-none"
      >
        <div className="flex min-h-0 flex-1 flex-col">
          {screen === 'list' ? (
            <CodeSketchDraftList
              onOpen={openDraft}
              onAttach={onAttach}
              onAttached={() => onOpenChange(false)}
            />
          ) : openedDraftId ? (
            <CodeSketchEditor
              draftId={openedDraftId}
              onBack={() => setScreen('list')}
              onDismiss={() => onOpenChange(false)}
              onAttach={handleAttach}
              attachError={attachError}
              registerRequestDismiss={(requestDismiss) => {
                requestDismissRef.current = requestDismiss;
              }}
            />
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Adjust state during render when `open` flips to false; React discards the in-progress render. */
function useResetOnClose(open: boolean, onReset: () => void) {
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (!open) onReset();
  }
}
