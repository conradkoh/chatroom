'use client';

import { Loader2 } from 'lucide-react';
import { useRef, type RefObject } from 'react';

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

/** The five states the switch controller exposes to the dialog. */
export type TeamSwitchPhase =
  'idle' | 'checking' | 'confirming' | 'switching' | 'conflict' | 'error';

export interface TeamSwitchConfirmDialogProps {
  open: boolean;
  /** Only `confirming`, `switching`, `conflict` and `error` render a body; the rest are closed. */
  phase: TeamSwitchPhase;
  teamName: string;
  /** Backend `activeAgentCount`: the only authoritative number the confirmation shows. */
  agentCount: number;
  /** Optional error copy for the `error` phase. Falls back to "Couldn't switch teams.". */
  errorMessage?: string;
  onConfirm: () => void;
  onTryAgain: () => void;
  onRetry: () => void;
  onCancel: () => void;
  /** Element focus returns to when the dialog closes: the picker trigger or `Save Changes`. */
  finalFocusRef?: RefObject<HTMLElement | null>;
}

/**
 * The body sentence for the confirmation. `activeAgentCount` is at least one for a
 * `confirmation_required` result; the zero branch is defensive only.
 */
function countSentence(count: number): string {
  if (count === 1) return '1 agent is running or starting.';
  if (count > 1) return `${count} agents are running or starting.`;
  return 'Agents are running or starting.';
}

const STOP_EXPLANATION =
  'Switching teams stops every agent in this chatroom. Nothing restarts automatically; start the new team when you are ready.';

const CONFLICT_MESSAGE =
  'The team or agent state changed while you were deciding. Nothing was switched.';

const ERROR_MESSAGE = "Couldn't switch teams.";

function ConfirmBody({ agentCount }: { agentCount: number }) {
  return (
    <>
      <p>{countSentence(agentCount)}</p>
      <p>{STOP_EXPLANATION}</p>
    </>
  );
}

interface DialogFooterProps {
  phase: TeamSwitchPhase;
  busy: boolean;
  cancelRef: RefObject<HTMLButtonElement | null>;
  primaryRef: RefObject<HTMLButtonElement | null>;
  onConfirm: () => void;
  onTryAgain: () => void;
  onRetry: () => void;
}

// fallow-ignore-next-line complexity
function DialogFooter({
  phase,
  busy,
  cancelRef,
  primaryRef,
  onConfirm,
  onTryAgain,
  onRetry,
}: DialogFooterProps) {
  const confirming = phase === 'confirming' || phase === 'switching';
  return (
    <AlertDialogFooter className="flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <AlertDialogCancel
        ref={cancelRef}
        disabled={busy}
        data-testid="team-switch-cancel"
        className="w-full sm:w-auto"
      >
        Cancel
      </AlertDialogCancel>
      {confirming ? (
        <Button
          type="button"
          variant="destructive"
          className="w-full sm:w-auto"
          disabled={busy}
          onClick={onConfirm}
          data-testid="team-switch-confirm"
        >
          {busy ? (
            <>
              <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              Switching…
            </>
          ) : (
            'Switch team'
          )}
        </Button>
      ) : phase === 'conflict' ? (
        <Button
          ref={primaryRef}
          type="button"
          className="w-full sm:w-auto"
          onClick={onTryAgain}
          data-testid="team-switch-try-again"
        >
          Try again
        </Button>
      ) : (
        <Button
          ref={primaryRef}
          type="button"
          className="w-full sm:w-auto"
          onClick={onRetry}
          data-testid="team-switch-retry"
        >
          Retry
        </Button>
      )}
    </AlertDialogFooter>
  );
}

/**
 * Guarded team-switch confirmation, shared by the two team pickers and Settings → Team.
 * Presentational only: the controller owns every call and every phase transition.
 */
// fallow-ignore-next-line complexity
export function TeamSwitchConfirmDialog({
  open,
  phase,
  teamName,
  agentCount,
  errorMessage,
  onConfirm,
  onTryAgain,
  onRetry,
  onCancel,
  finalFocusRef,
}: TeamSwitchConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const busy = phase === 'switching';
  const confirming = phase === 'confirming' || phase === 'switching';

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onCancel();
      }}
    >
      <AlertDialogContent
        data-testid="team-switch-dialog"
        className="data-[size=default]:max-w-[calc(100%-2rem)]"
        initialFocus={phase === 'confirming' ? cancelRef : primaryRef}
        finalFocus={finalFocusRef}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Switch to {teamName}?</AlertDialogTitle>
          <AlertDialogDescription render={<div className="space-y-3 text-left" />}>
            {confirming ? (
              <ConfirmBody agentCount={agentCount} />
            ) : phase === 'conflict' ? (
              <p>{CONFLICT_MESSAGE}</p>
            ) : (
              <InlineFeedback
                className="text-[11px]"
                feedback={{ id: 0, tone: 'error', message: errorMessage ?? ERROR_MESSAGE }}
              />
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <DialogFooter
          phase={phase}
          busy={busy}
          cancelRef={cancelRef}
          primaryRef={primaryRef}
          onConfirm={onConfirm}
          onTryAgain={onTryAgain}
          onRetry={onRetry}
        />
      </AlertDialogContent>
    </AlertDialog>
  );
}
