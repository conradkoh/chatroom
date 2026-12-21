'use client';

import { ArrowRight, Loader2, X } from 'lucide-react';
import { useRef } from 'react';

import {
  TeamSwitchConfirmDialog,
  type TeamSwitchConfirmDialogProps,
} from './TeamSwitchConfirmDialog';

import { InlineFeedback } from '@/components/inline-feedback';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

/** The prompt action that is in flight; each one names its own spinner label. */
export type TrioMigrationBusyAction = 'move' | 'dismiss';

export interface TrioMigrationPromptProps {
  open: boolean;
  /** Non-null shows the inline error above the footer. */
  errorMessage: string | null;
  /** Non-null draws the spinner label for the action in flight. */
  busyAction: TrioMigrationBusyAction | null;
  /** True while the confirmation dialog is open or a dismissal is saving. */
  locked: boolean;
  confirmDialogProps: TeamSwitchConfirmDialogProps;
  onMove: () => void;
  onDismiss: () => void;
  onClose: () => void;
}

const EFFECTS = [
  'Copies your Trio favourite models to Trio v2 on every machine. Existing Trio v2 favourites stay.',
  'Stops any running or starting agents in this chatroom.',
  'Starts nothing automatically. Start the new team when you are ready.',
] as const;

const NOTE = 'You can still switch teams later in Settings → Team or the Agents panel.';

/**
 * First-open Trio to Trio v2 offer. Presentational only: the hook owns the queries,
 * the guarded switch, and every phase transition.
 */
export function TrioMigrationPromptDialog({
  open,
  errorMessage,
  busyAction,
  locked,
  confirmDialogProps,
  onMove,
  onDismiss,
  onClose,
}: TrioMigrationPromptProps) {
  const moveButtonRef = useRef<HTMLButtonElement>(null);
  const dismissBusy = busyAction === 'dismiss';
  const moveBusy = busyAction === 'move';

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !locked) onClose();
      }}
    >
      <DialogContent
        data-testid="trio-migration-prompt"
        className="sm:max-w-lg"
        showCloseButton={false}
        initialFocus={moveButtonRef}
      >
        <DialogHeader className="pr-10">
          <DialogTitle>Move this chatroom to Trio v2?</DialogTitle>
          <DialogDescription>
            Trio is retired. Trio v2 is the new team for this chatroom.
          </DialogDescription>
        </DialogHeader>

        <button
          type="button"
          data-testid="trio-migration-close"
          aria-label="Close"
          disabled={locked}
          onClick={onClose}
          className="absolute top-4 right-4 rounded-none p-1 text-chatroom-text-muted opacity-70 transition-opacity hover:opacity-100 hover:text-chatroom-text-primary focus:outline-none disabled:pointer-events-none disabled:opacity-30"
        >
          <X size={16} aria-hidden="true" />
        </button>

        <div data-testid="trio-migration-team-change" className="flex items-stretch gap-2">
          <div className="min-w-0 flex-1 border border-chatroom-border bg-chatroom-bg-tertiary p-2.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted">
              Current
            </div>
            <div className="mt-0.5 text-xs font-bold uppercase tracking-wider text-chatroom-text-primary">
              Trio
            </div>
            <div className="mt-1 text-[10px] leading-4 text-chatroom-text-secondary">
              coordinator · specifier · builder
            </div>
          </div>
          <ArrowRight
            size={12}
            aria-hidden="true"
            className="shrink-0 self-center text-chatroom-text-muted"
          />
          <div className="min-w-0 flex-1 border border-chatroom-border bg-chatroom-bg-tertiary p-2.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted">
              New
            </div>
            <div className="mt-0.5 text-xs font-bold uppercase tracking-wider text-chatroom-text-primary">
              Trio v2
            </div>
            <div className="mt-1 text-[10px] leading-4 text-chatroom-text-secondary">
              coordinator · prime · refine
            </div>
          </div>
        </div>

        <ul className="space-y-1.5 text-xs leading-5 text-chatroom-text-secondary">
          {EFFECTS.map((effect) => (
            <li key={effect} className="flex items-start gap-2">
              <span
                aria-hidden="true"
                className="mt-2 h-1.5 w-1.5 shrink-0 bg-chatroom-text-muted"
              />
              <span>{effect}</span>
            </li>
          ))}
        </ul>

        <p className="text-[10px] leading-4 text-chatroom-text-muted">{NOTE}</p>

        {errorMessage ? (
          <InlineFeedback
            feedback={{ id: 0, tone: 'error', message: errorMessage }}
            data-testid="trio-migration-error"
            className="text-[11px]"
          />
        ) : null}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            className="w-full sm:w-auto"
            disabled={locked}
            aria-busy={dismissBusy}
            onClick={onDismiss}
            data-testid="trio-migration-dismiss"
          >
            {dismissBusy ? (
              <>
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                Saving…
              </>
            ) : (
              "Don't ask again"
            )}
          </Button>
          <Button
            ref={moveButtonRef}
            type="button"
            className="w-full sm:w-auto"
            disabled={locked}
            aria-busy={moveBusy}
            onClick={onMove}
            data-testid="trio-migration-move"
          >
            {moveBusy ? (
              <>
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                Moving…
              </>
            ) : (
              'Move to Trio v2'
            )}
          </Button>
        </DialogFooter>

        <TeamSwitchConfirmDialog {...confirmDialogProps} finalFocusRef={moveButtonRef} />
      </DialogContent>
    </Dialog>
  );
}
