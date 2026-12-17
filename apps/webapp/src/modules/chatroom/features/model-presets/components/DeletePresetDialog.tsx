'use client';

import { Loader2 } from 'lucide-react';
import { useRef, useState, type RefObject } from 'react';

import type { AgentModelPresetSummary, DeleteAgentModelPresetResult } from '../types/modelPresets';

import { InlineFeedback } from '@/components/inline-feedback';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

export interface DeletePresetDialogProps {
  preset: AgentModelPresetSummary | null;
  /** The trigger to return focus to after close. */
  finalFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  onDelete: (
    presetId: AgentModelPresetSummary['presetId']
  ) => Promise<DeleteAgentModelPresetResult>;
}

/** Surface 4: the named delete confirmation. */
export function DeletePresetDialog(props: DeletePresetDialogProps) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  // `deleted` and `not_found` both close: a preset another tab removed is the intent.
  const confirm = async () => {
    if (!props.preset || deleting) return;
    setDeleting(true);
    setError(null);
    try {
      await props.onDelete(props.preset.presetId);
      props.onClose();
    } catch {
      setError('Could not delete the preset.');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <AlertDialog
      open={props.preset !== null}
      onOpenChange={(next) => {
        if (!next && !deleting) {
          setError(null);
          props.onClose();
        }
      }}
    >
      <AlertDialogContent
        data-testid="preset-delete-dialog"
        className="data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-md"
        initialFocus={cancelRef}
        finalFocus={props.finalFocusRef}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Delete preset “{props.preset?.name}”?</AlertDialogTitle>
          <AlertDialogDescription className="space-y-2 text-left">
            The preset is removed for this machine and team. Every agent keeps its current harness
            and model.
            {error ? (
              <InlineFeedback
                data-testid="preset-delete-error"
                className="text-[11px]"
                feedback={{ id: 0, tone: 'error', message: error }}
              />
            ) : null}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel
            ref={cancelRef}
            disabled={deleting}
            data-testid="preset-delete-cancel"
            className="w-full sm:w-auto"
          >
            Cancel
          </AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            disabled={deleting}
            aria-busy={deleting}
            onClick={confirm}
            data-testid="preset-delete-confirm"
            className="w-full sm:w-auto"
          >
            {deleting ? (
              <>
                <Loader2
                  size={14}
                  aria-hidden
                  className="animate-spin motion-reduce:animate-none"
                />
                Deleting...
              </>
            ) : (
              'Delete preset'
            )}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
