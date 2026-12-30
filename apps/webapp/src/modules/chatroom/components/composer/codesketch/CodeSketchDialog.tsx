'use client';

import { useCallback, useRef, useState } from 'react';

import { CodeSketchDraftList } from './CodeSketchDraftList';
import { CodeSketchEditor } from './CodeSketchEditor';

import { Dialog, DialogContent } from '@/components/ui/dialog';

export type CodeSketchDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAttach: (draft: { id: string; name: string; fileCount: number; contentChars: number }) => boolean;
};

export function CodeSketchDialog({ open, onOpenChange, onAttach }: CodeSketchDialogProps) {
  const [screen, setScreen] = useState<'list' | 'editor'>('list');
  const [openedDraftId, setOpenedDraftId] = useState<string | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);
  const requestDismissRef = useRef<() => void>(() => onOpenChange(false));

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen) onOpenChange(true);
      else requestDismissRef.current();
    },
    [onOpenChange]
  );

  const openDraft = (draftId: string) => {
    setAttachError(null);
    setOpenedDraftId(draftId);
    setScreen('editor');
  };

  const handleAttach = useCallback(
    (draft: { id: string; name: string; fileCount: number; contentChars: number }): boolean => {
      const ok = onAttach(draft);
      if (!ok) {
        setAttachError('This sketch is already attached, or the attachment limit was reached.');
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
            <CodeSketchDraftList onOpen={openDraft} />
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
