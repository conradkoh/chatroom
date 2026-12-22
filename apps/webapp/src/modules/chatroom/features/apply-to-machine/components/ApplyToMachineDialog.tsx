'use client';

import { Loader2 } from 'lucide-react';
import { useRef, useState, type RefObject } from 'react';

import {
  APPLY_TO_MACHINE_COPY,
  describeApplyToMachineStartError,
  mapApplyToMachineUnavailable,
  sameTeamConsequence,
  switchConsequence,
} from '../lib/applyToMachineCopy';
import type { ApplyToMachineStartResult } from '../types/applyToMachine';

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

export interface ApplyToMachineDialogProps {
  open: boolean;
  sourceTeamName: string;
  workspaceLabel: string;
  hasSavedSettings: boolean;
  finalFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  onStarted: () => void;
  start: () => Promise<ApplyToMachineStartResult>;
}

/** Surface 3: the static confirmation dialog that starts a run. */
// fallow-ignore-next-line complexity
export function ApplyToMachineDialog(props: ApplyToMachineDialogProps) {
  const [isStarting, setIsStarting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const startingRef = useRef(false);

  const close = () => {
    setErrorMessage(null);
    props.onClose();
  };

  // fallow-ignore-next-line complexity
  const confirm = async () => {
    if (startingRef.current) return;
    startingRef.current = true;
    setIsStarting(true);
    setErrorMessage(null);
    try {
      const result = await props.start();
      if (result.outcome === 'started' || result.outcome === 'existing') {
        props.onStarted();
        return;
      }
      if (result.outcome === 'unavailable') {
        setErrorMessage(mapApplyToMachineUnavailable(result.unavailable));
        return;
      }
      setErrorMessage(APPLY_TO_MACHINE_COPY.inProgress);
    } catch (error) {
      setErrorMessage(describeApplyToMachineStartError(error));
    } finally {
      startingRef.current = false;
      setIsStarting(false);
    }
  };

  return (
    <AlertDialog
      open={props.open}
      onOpenChange={(next) => {
        if (!next && !isStarting) close();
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
          <dl
            data-testid="apply-to-machine-source"
            className="space-y-1 border border-chatroom-border bg-chatroom-bg-tertiary p-3 text-xs"
          >
            <div className="flex flex-wrap gap-x-2">
              <dt className="w-14 shrink-0 text-[10px] font-bold uppercase tracking-widest text-chatroom-text-muted">
                {APPLY_TO_MACHINE_COPY.dialogTeamLabel}
              </dt>
              <dd className="min-w-0 break-all font-bold text-chatroom-text-primary">
                {props.sourceTeamName}
              </dd>
            </div>
            <div className="flex flex-wrap gap-x-2">
              <dt className="w-14 shrink-0 text-[10px] font-bold uppercase tracking-widest text-chatroom-text-muted">
                {APPLY_TO_MACHINE_COPY.dialogWorkspaceLabel}
              </dt>
              <dd className="min-w-0 break-all font-mono text-chatroom-text-secondary">
                {props.workspaceLabel}
              </dd>
            </div>
          </dl>
          {!props.hasSavedSettings ? (
            <p
              data-testid="apply-to-machine-no-settings-note"
              className="text-[10px] leading-4 text-chatroom-status-warning"
            >
              {APPLY_TO_MACHINE_COPY.noSavedSettingsNote}
            </p>
          ) : null}
          <p className="text-xs leading-5 text-chatroom-text-secondary">
            {APPLY_TO_MACHINE_COPY.dialogRunNote}
          </p>
          <p className="text-xs leading-5 text-chatroom-text-secondary">
            {switchConsequence(props.sourceTeamName)}
          </p>
          <p className="text-xs leading-5 text-chatroom-text-secondary">
            {sameTeamConsequence(props.sourceTeamName)}
          </p>
          {errorMessage ? (
            <InlineFeedback
              variant="text"
              data-testid="apply-to-machine-start-error"
              className="text-[11px] leading-4"
              feedback={{ id: 0, tone: 'error', message: errorMessage }}
            />
          ) : null}
        </AlertDialogDescription>
        <AlertDialogFooter className="shrink-0 flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <AlertDialogCancel
            ref={cancelRef}
            disabled={isStarting}
            data-testid="apply-to-machine-cancel"
            className="w-full sm:w-auto"
          >
            {APPLY_TO_MACHINE_COPY.cancel}
          </AlertDialogCancel>
          <Button
            type="button"
            onClick={() => void confirm()}
            disabled={isStarting}
            aria-busy={isStarting || undefined}
            data-testid="apply-to-machine-confirm"
            className={cn(
              'h-auto min-h-9 w-full whitespace-normal py-2 text-center leading-tight sm:w-auto',
              chatroomIndustrialButtonPrimaryClassName
            )}
          >
            {isStarting ? (
              <>
                <Loader2
                  size={14}
                  aria-hidden
                  className="animate-spin motion-reduce:animate-none"
                />
                {APPLY_TO_MACHINE_COPY.starting}
              </>
            ) : (
              APPLY_TO_MACHINE_COPY.confirmLabel
            )}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
