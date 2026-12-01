'use client';

import type { RefObject } from 'react';

import { RemoteFolderBrowser } from './RemoteFolderBrowser';

import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import type { RemoteFolderBrowserState } from '@/hooks/useRemoteFolderBrowser';

export interface FolderPickerDialogProps {
  /** The same DOM id the Browse button uses for aria-controls. */
  id: string;
  browser: RemoteFolderBrowserState;
  /** Caption for the first load; the call-site waitingText. */
  loadingCaption: string;
  /** Fired after select() or cancel(); the field moves focus. */
  onExit: (reason: 'select' | 'cancel') => void;
  /** Cancels the session when the dialog is dismissed outside the browser footer. */
  onClose: () => void;
  /** The field points this at the input (select) or Browse (cancel) before the dialog closes. */
  returnFocusRef: RefObject<HTMLElement | null>;
}

/**
 * The folder browser as a chatroom modal: shell and layout only. The browser keeps the session, its
 * single scroll region and its overlay-dismiss handler, so the folder list is never a second scroll
 * region inside the step body.
 */
export function FolderPickerDialog({
  id,
  browser,
  loadingCaption,
  onExit,
  onClose,
  returnFocusRef,
}: FolderPickerDialogProps) {
  const machine = browser.machineDisplayName ?? 'machine';
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        data-testid="folder-picker-dialog"
        showCloseButton={false}
        // The browser focuses its own heading on mount, so Base UI must not pick a target.
        initialFocus={false}
        finalFocus={() => returnFocusRef.current ?? true}
        // `flex!` and the `!` markers beat the industrial `grid p-6 gap-4 sm:max-w-lg`. No overflow
        // utility here: the browser body is the one scroll region.
        className="flex! max-h-[min(90dvh,40rem)] min-h-0 flex-col gap-0! p-0! sm:max-w-2xl!"
      >
        <DialogTitle className="sr-only">Browse folders on {machine}</DialogTitle>
        <RemoteFolderBrowser
          id={id}
          layout="fill"
          browser={browser}
          loadingCaption={loadingCaption}
          onExit={onExit}
        />
      </DialogContent>
    </Dialog>
  );
}
