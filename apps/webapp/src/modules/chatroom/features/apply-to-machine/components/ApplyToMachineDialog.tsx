'use client';

import { Loader2 } from 'lucide-react';
import { useRef, useState, type RefObject } from 'react';

import {
  APPLY_TO_MACHINE_COPY,
  applyToMachinePrimaryLabel,
  describeApplyToMachineError,
  describeApplyToMachinePlanCounts,
  planTargetRows,
  sameTeamConsequence,
  switchConsequence,
} from '../lib/applyToMachineCopy';
import type { ApplyToMachinePlan, ApplyToMachineResult } from '../types/applyToMachine';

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
import { cn } from '@/lib/utils';
import { chatroomIndustrialButtonPrimaryClassName } from '@/modules/chatroom/components/shared/industrialDialogStyles';

type Phase = 'idle' | 'stale' | 'failed';

export interface ApplyToMachineDialogProps {
  open: boolean;
  plan: ApplyToMachinePlan | undefined;
  isLoading: boolean;
  unavailableReason: string | null;
  isApplying: boolean;
  finalFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  onApplyStart: () => void;
  onApplied: (result: Extract<ApplyToMachineResult, { outcome: 'complete' }>) => void;
  onReviewAgain: () => void;
  /** Runs the confirming mutation with the current plan token. */
  apply: () => Promise<ApplyToMachineResult>;
}

/** Surface 3: the confirmation dialog and its loading, stale, error, and busy states. */
// fallow-ignore-next-line complexity
export function ApplyToMachineDialog(props: ApplyToMachineDialogProps) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const busy = props.isApplying;

  const counts = props.plan ? describeApplyToMachinePlanCounts(props.plan.counts) : null;
  // An error keeps the idle phase so the primary returns to its enabled state for a retry.
  const canApply =
    !!props.plan &&
    props.plan.unavailable === null &&
    !props.isLoading &&
    !props.isApplying &&
    props.unavailableReason === null &&
    counts !== null &&
    counts.changeCount > 0 &&
    phase !== 'stale';

  const close = () => {
    setPhase('idle');
    setErrorMessage(null);
    props.onClose();
  };

  const runApply = async () => {
    if (!canApply) return;
    setPhase('idle');
    setErrorMessage(null);
    props.onApplyStart();
    try {
      const result = await props.apply();
      if (result.outcome === 'stale_source') {
        setPhase('stale');
        return;
      }
      props.onApplied(result);
      close();
    } catch (error) {
      setPhase('failed');
      setErrorMessage(describeApplyToMachineError(error));
    }
  };

  const targetRows =
    props.plan && !props.isLoading && !props.unavailableReason ? planTargetRows(props.plan) : [];

  return (
    <AlertDialog
      open={props.open}
      onOpenChange={(next) => {
        if (!next && !busy) close();
      }}
    >
      <AlertDialogContent
        data-testid="apply-to-machine-dialog"
        className="flex min-h-0 max-h-[calc(100dvh-2rem)] flex-col gap-4 overflow-hidden data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-lg"
        initialFocus={cancelRef}
        finalFocus={props.finalFocusRef}
      >
        <AlertDialogHeader className="shrink-0">
          <AlertDialogTitle>{APPLY_TO_MACHINE_COPY.dialogTitle}</AlertDialogTitle>
        </AlertDialogHeader>
        <AlertDialogDescription
          className="min-h-0 flex-1 overflow-y-auto pr-1"
          tabIndex={0}
          render={<div className="space-y-3 text-left" />}
        >
          {props.isLoading ? (
            <p role="status" className="text-xs text-chatroom-text-muted">
              {APPLY_TO_MACHINE_COPY.dialogLoading}
            </p>
          ) : null}
          {props.unavailableReason ? (
            <InlineFeedback
              data-testid="apply-to-machine-plan-unavailable"
              className="text-[11px]"
              feedback={{ id: 0, tone: 'error', message: props.unavailableReason }}
            />
          ) : null}
          {phase === 'stale' ? (
            <p data-testid="apply-to-machine-stale">{APPLY_TO_MACHINE_COPY.staleSource}</p>
          ) : null}
          {phase === 'failed' && errorMessage ? (
            <InlineFeedback
              data-testid="apply-to-machine-error"
              className="text-[11px]"
              feedback={{ id: 0, tone: 'error', message: errorMessage }}
            />
          ) : null}
          {props.plan && counts && !props.isLoading && !props.unavailableReason ? (
            <>
              <dl
                data-testid="apply-to-machine-source"
                className="space-y-1 border border-chatroom-border bg-chatroom-bg-tertiary p-3 text-xs"
              >
                <div className="flex flex-wrap gap-x-2">
                  <dt className="w-14 shrink-0 text-[10px] font-bold uppercase tracking-widest text-chatroom-text-muted">
                    {APPLY_TO_MACHINE_COPY.dialogTeamLabel}
                  </dt>
                  <dd className="min-w-0 break-all font-bold text-chatroom-text-primary">
                    {props.plan.source.teamName}
                  </dd>
                </div>
                <div className="flex flex-wrap gap-x-2">
                  <dt className="w-14 shrink-0 text-[10px] font-bold uppercase tracking-widest text-chatroom-text-muted">
                    {APPLY_TO_MACHINE_COPY.dialogWorkspaceLabel}
                  </dt>
                  <dd className="min-w-0 break-all font-mono text-chatroom-text-secondary">
                    {props.plan.source.workspaceLabel}
                  </dd>
                </div>
              </dl>
              <div data-testid="apply-to-machine-counts" className="space-y-1 text-xs">
                <p className="font-bold text-chatroom-text-primary">{counts.changeCountsLine}</p>
                {counts.agentCountsLine ? (
                  <p className="text-chatroom-text-secondary">{counts.agentCountsLine}</p>
                ) : null}
              </div>
              <ul
                data-testid="apply-to-machine-targets"
                className="max-h-[32dvh] space-y-1.5 overflow-y-auto border border-chatroom-border bg-chatroom-bg-tertiary p-3 text-xs sm:max-h-[40dvh]"
              >
                {targetRows.map((row) => (
                  <li
                    key={row.chatroomId}
                    data-testid="apply-to-machine-target"
                    className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5"
                  >
                    <span className="font-bold uppercase tracking-wide text-chatroom-text-primary">
                      {row.displayName}
                    </span>
                    <span className={cn('font-mono text-[10px] font-bold', row.labelClassName)}>
                      {row.label}
                    </span>
                    {row.reason ? (
                      <span className={cn('min-w-0 break-words', row.reasonClassName)}>
                        — {row.reason}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
              {props.plan.counts.teamSwitched > 0 ? (
                <p>{switchConsequence(props.plan.source.teamName)}</p>
              ) : null}
              <p>{sameTeamConsequence(props.plan.source.teamName)}</p>
            </>
          ) : null}
        </AlertDialogDescription>
        <AlertDialogFooter className="shrink-0 flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <AlertDialogCancel
            ref={cancelRef}
            disabled={busy}
            data-testid="apply-to-machine-cancel"
            className="w-full sm:w-auto"
          >
            {APPLY_TO_MACHINE_COPY.cancel}
          </AlertDialogCancel>
          {phase === 'stale' ? (
            <Button
              type="button"
              onClick={() => {
                setPhase('idle');
                setErrorMessage(null);
                props.onReviewAgain();
              }}
              data-testid="apply-to-machine-review-again"
              className={cn('w-full sm:w-auto', chatroomIndustrialButtonPrimaryClassName)}
            >
              {APPLY_TO_MACHINE_COPY.reviewAgain}
            </Button>
          ) : (
            <Button
              type="button"
              onClick={() => void runApply()}
              disabled={!canApply}
              aria-busy={props.isApplying || undefined}
              data-testid="apply-to-machine-confirm"
              className={cn('w-full sm:w-auto', chatroomIndustrialButtonPrimaryClassName)}
            >
              {props.isApplying ? (
                <>
                  <Loader2 size={14} aria-hidden className="animate-spin" />
                  {APPLY_TO_MACHINE_COPY.applying}
                </>
              ) : (
                applyToMachinePrimaryLabel(counts?.changeCount ?? 0)
              )}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
