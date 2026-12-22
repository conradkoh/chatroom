'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import { usePaginatedQuery, type PaginatedQueryReference } from 'convex/react';
import { useSessionId } from 'convex-helpers/react/sessions';
import { Loader2, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

import {
  APPLY_TO_MACHINE_COPY,
  applyToMachineProgressValue,
  describeApplyToMachineActionError,
  describeApplyToMachineProgress,
  describeApplyToMachineTargetRow,
  describeApplyToMachineTerminal,
  describeStopConfirmBody,
  type ApplyToMachineTerminalView,
} from '../lib/applyToMachineCopy';
import type {
  ApplyToMachineCancelResult,
  ApplyToMachineDismissResult,
  ApplyToMachineRun,
  ApplyToMachineTargetJob,
} from '../types/applyToMachine';

import { InlineFeedback } from '@/components/inline-feedback';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { cn } from '@/lib/utils';

export interface ApplyToMachineRunPanelProps {
  run: ApplyToMachineRun;
  cancelRun: () => Promise<ApplyToMachineCancelResult>;
  dismissRun: () => Promise<ApplyToMachineDismissResult>;
  /** Return-focus target after Dismiss removes the panel. Pass the apply trigger ref. */
  returnFocusRef: RefObject<HTMLElement | null>;
}

// ─── Active panel ────────────────────────────────────────────────────────────

interface ActiveApplyPanelProps {
  run: ApplyToMachineRun;
  cancelRun: () => Promise<ApplyToMachineCancelResult>;
  onCancelSettled: () => void;
}

// fallow-ignore-next-line complexity
function ActiveApplyPanel({ run, cancelRun, onCancelSettled }: ActiveApplyPanelProps) {
  const [confirming, setConfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const stopRef = useRef<HTMLButtonElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const stoppingRef = useRef(false);
  const wasConfirmingRef = useRef(false);

  useEffect(() => {
    if (wasConfirmingRef.current === confirming) return;
    wasConfirmingRef.current = confirming;
    if (confirming) keepRef.current?.focus();
    else cancelButtonRef.current?.focus();
  }, [confirming]);

  const stop = async () => {
    if (stoppingRef.current) return;
    stoppingRef.current = true;
    setCancelling(true);
    setCancelError(null);
    try {
      await cancelRun();
      onCancelSettled();
    } catch (error) {
      setCancelError(describeApplyToMachineActionError(error));
    } finally {
      stoppingRef.current = false;
      setCancelling(false);
    }
  };

  const progress = applyToMachineProgressValue(run);

  return (
    <div>
      <div className="flex items-center gap-1.5 border-b border-chatroom-border bg-chatroom-bg-tertiary px-2 py-1.5">
        <Loader2
          size={12}
          aria-hidden
          className="shrink-0 animate-spin text-chatroom-text-muted motion-reduce:animate-none"
        />
        <p className="min-w-0 text-[10px] font-bold uppercase tracking-wider text-chatroom-text-primary">
          {APPLY_TO_MACHINE_COPY.runHeader}
        </p>
      </div>
      <div className="space-y-1.5 px-2 py-1.5">
        <p
          role="status"
          data-testid="apply-to-machine-progress"
          className="text-[10px] leading-4 text-chatroom-text-secondary"
        >
          {describeApplyToMachineProgress(run)}
        </p>
        <Progress
          value={progress.value}
          max={progress.max}
          aria-label={APPLY_TO_MACHINE_COPY.progressAriaLabel}
        />
        {confirming ? (
          <div
            role="alertdialog"
            aria-labelledby="apply-to-machine-stop-title"
            data-testid="apply-to-machine-stop-confirm"
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !cancelling) {
                event.stopPropagation();
                setConfirming(false);
              }
            }}
            className="space-y-2 border border-chatroom-status-warning/40 bg-chatroom-status-warning/10 p-2 text-[10px] leading-4"
          >
            <p id="apply-to-machine-stop-title" className="font-bold text-chatroom-text-primary">
              {APPLY_TO_MACHINE_COPY.stopConfirmTitle}
            </p>
            <p
              data-testid="apply-to-machine-stop-body"
              className="break-words text-chatroom-text-secondary"
            >
              {describeStopConfirmBody(run)}
            </p>
            <div className="flex flex-col gap-1.5">
              <Button
                ref={keepRef}
                type="button"
                variant="secondary"
                size="sm"
                disabled={cancelling}
                onClick={() => setConfirming(false)}
                data-testid="apply-to-machine-stop-keep"
                className="w-full text-[10px] font-bold uppercase tracking-wider"
              >
                {APPLY_TO_MACHINE_COPY.stopKeep}
              </Button>
              <Button
                ref={stopRef}
                type="button"
                variant="destructive"
                size="sm"
                disabled={cancelling}
                aria-busy={cancelling || undefined}
                onClick={() => void stop()}
                data-testid="apply-to-machine-stop-confirm-button"
                className="w-full text-[10px] font-bold uppercase tracking-wider"
              >
                {cancelling ? (
                  <>
                    <Loader2
                      size={12}
                      aria-hidden
                      className="animate-spin motion-reduce:animate-none"
                    />
                    {APPLY_TO_MACHINE_COPY.cancellingRun}
                  </>
                ) : (
                  APPLY_TO_MACHINE_COPY.stopConfirm
                )}
              </Button>
            </div>
          </div>
        ) : (
          <Button
            ref={cancelButtonRef}
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setConfirming(true)}
            data-testid="apply-to-machine-cancel-run"
            className="w-full text-[10px] font-bold uppercase tracking-wider"
          >
            {APPLY_TO_MACHINE_COPY.cancelRun}
          </Button>
        )}
        {cancelError ? (
          <InlineFeedback
            variant="text"
            data-testid="apply-to-machine-cancel-error"
            className="text-[10px] leading-4"
            feedback={{ id: 0, tone: 'error', message: cancelError }}
          />
        ) : null}
      </div>
    </div>
  );
}

// ─── Terminal panel ──────────────────────────────────────────────────────────

const SKELETON_ROWS = [
  { name: 'w-2/5', label: 'w-1/4' },
  { name: 'w-1/3', label: 'w-1/5' },
  { name: 'w-1/2', label: 'w-1/6' },
] as const;

function TargetsSkeleton() {
  return (
    <div
      role="status"
      aria-label={APPLY_TO_MACHINE_COPY.targetsLoadingLabel}
      aria-busy="true"
      data-testid="apply-to-machine-targets-loading"
      className="space-y-1.5 px-2 py-1.5"
    >
      <div aria-hidden="true" className="space-y-1.5">
        {SKELETON_ROWS.map((widths, index) => (
          <div key={widths.name} className="flex items-center gap-1.5">
            <span
              className={cn(
                'h-2.5 animate-pulse bg-chatroom-text-muted/30 motion-reduce:animate-none',
                widths.name
              )}
              style={{ animationDelay: `${index * 150}ms` }}
            />
            <span
              className={cn(
                'h-2.5 animate-pulse bg-chatroom-text-muted/30 motion-reduce:animate-none',
                widths.label
              )}
              style={{ animationDelay: `${index * 150}ms` }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

function TargetRow({ job }: { job: ApplyToMachineTargetJob }) {
  const row = describeApplyToMachineTargetRow(job);
  return (
    <li
      data-testid={`apply-to-machine-summary-row-${row.chatroomId}`}
      className="break-words text-[10px] leading-4"
    >
      <span className="break-words font-bold uppercase tracking-wide text-chatroom-text-primary">
        {row.displayName}
      </span>
      <span className={cn('ml-1.5 font-mono font-bold', row.labelClassName)}>{row.label}</span>
      {row.reason ? (
        <span className={cn('ml-1 break-words', row.reasonClassName)}>— {row.reason}</span>
      ) : null}
      {row.failedRoles.map((failed) => (
        <span
          key={failed.role}
          className="mt-0.5 block break-words pl-2 text-chatroom-status-error"
        >
          {failed.role} — {failed.reason}
        </span>
      ))}
    </li>
  );
}

interface TerminalApplyPanelProps {
  run: ApplyToMachineRun;
  view: ApplyToMachineTerminalView;
  dismissRun: () => Promise<ApplyToMachineDismissResult>;
  returnFocusRef: RefObject<HTMLElement | null>;
  dismissRef: RefObject<HTMLButtonElement | null>;
}

// fallow-ignore-next-line complexity
function TerminalApplyPanel({
  run,
  view,
  dismissRun,
  returnFocusRef,
  dismissRef,
}: TerminalApplyPanelProps) {
  const [sessionId] = useSessionId();
  const paginated = usePaginatedQuery(
    api.applyToMachine.listTargets as PaginatedQueryReference,
    { sessionId, runId: run.runId },
    { initialNumItems: 50 }
  );
  const jobs = paginated.results as ApplyToMachineTargetJob[];
  const [dismissing, setDismissing] = useState(false);
  const [dismissError, setDismissError] = useState<string | null>(null);
  const dismissingRef = useRef(false);

  // fallow-ignore-next-line complexity
  const dismiss = async () => {
    if (dismissingRef.current) return;
    dismissingRef.current = true;
    setDismissing(true);
    setDismissError(null);
    try {
      const result = await dismissRun();
      if (result.outcome === 'dismissed' || result.outcome === 'not_found') {
        const target = returnFocusRef.current;
        if (target && !(target instanceof HTMLButtonElement && target.disabled)) target.focus();
      }
    } catch (error) {
      setDismissError(describeApplyToMachineActionError(error));
    } finally {
      dismissingRef.current = false;
      setDismissing(false);
    }
  };

  const showLoadMore = paginated.status === 'CanLoadMore' || paginated.status === 'LoadingMore';

  return (
    <div>
      <div className="flex items-center justify-between gap-2 border-b border-chatroom-border bg-chatroom-bg-tertiary px-2 py-1">
        <p
          data-testid="apply-to-machine-run-header"
          className={cn(
            'min-w-0 text-[10px] font-bold uppercase tracking-wider',
            view.tone === 'error' ? 'text-chatroom-status-error' : 'text-chatroom-text-primary'
          )}
        >
          {view.header}
        </p>
        <button
          ref={dismissRef}
          type="button"
          onClick={() => void dismiss()}
          disabled={dismissing}
          aria-label={APPLY_TO_MACHINE_COPY.summaryDismiss}
          title={APPLY_TO_MACHINE_COPY.summaryDismiss}
          data-testid="apply-to-machine-summary-dismiss"
          className="-my-0.5 -mr-1 flex h-6 w-6 shrink-0 items-center justify-center border border-transparent text-chatroom-text-muted transition-colors enabled:hover:text-chatroom-text-primary focus:outline-none focus:border-chatroom-accent disabled:cursor-not-allowed disabled:opacity-50"
        >
          {dismissing ? (
            <Loader2 size={12} aria-hidden className="animate-spin motion-reduce:animate-none" />
          ) : (
            <X size={12} aria-hidden />
          )}
        </button>
      </div>
      {dismissError ? (
        <div className="px-2 pt-1.5">
          <InlineFeedback
            variant="text"
            data-testid="apply-to-machine-dismiss-error"
            className="text-[10px] leading-4"
            feedback={{ id: 0, tone: 'error', message: dismissError }}
          />
        </div>
      ) : null}
      <div className="space-y-1.5 px-2 py-1.5">
        {view.message ? (
          <p
            data-testid="apply-to-machine-run-message"
            className="break-words text-[10px] leading-4 text-chatroom-text-secondary"
          >
            {view.message}
          </p>
        ) : null}
        <p
          data-testid="apply-to-machine-run-counts"
          className="break-words text-[10px] leading-4 text-chatroom-text-secondary"
        >
          {view.countsLine}
        </p>
      </div>
      {run.counts.total > 0 ? (
        <div className="border-t border-chatroom-border">
          {paginated.status === 'LoadingFirstPage' ? (
            <TargetsSkeleton />
          ) : (
            <>
              <ul
                data-testid="apply-to-machine-run-targets"
                className="max-h-[10rem] space-y-1 overflow-y-auto px-2 py-1.5"
              >
                {jobs.map((job) => (
                  <TargetRow key={job.chatroomId} job={job} />
                ))}
              </ul>
              {showLoadMore ? (
                <div className="border-t border-chatroom-border px-2 py-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={paginated.status === 'LoadingMore'}
                    onClick={() => paginated.loadMore(50)}
                    data-testid="apply-to-machine-load-more"
                    className="w-full text-[10px] font-bold uppercase tracking-wider"
                  >
                    {paginated.status === 'LoadingMore' ? (
                      <Loader2
                        size={12}
                        aria-hidden
                        className="animate-spin motion-reduce:animate-none"
                      />
                    ) : null}
                    {APPLY_TO_MACHINE_COPY.loadMore}
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

// ─── Root panel ──────────────────────────────────────────────────────────────

/** Surface 4: the active progress panel and the terminal result panel. */
// fallow-ignore-next-line complexity
export function ApplyToMachineRunPanel(props: ApplyToMachineRunPanelProps) {
  const view = describeApplyToMachineTerminal(props.run);
  const isActive = view === null;
  const dismissRef = useRef<HTMLButtonElement>(null);
  const wasActiveRef = useRef(isActive);
  const focusInsideRef = useRef(false);
  const dismissFocusRequestedRef = useRef(false);

  // fallow-ignore-next-line complexity
  useEffect(() => {
    if (wasActiveRef.current && !isActive) {
      if (dismissFocusRequestedRef.current || focusInsideRef.current) {
        dismissRef.current?.focus();
      }
    }
    wasActiveRef.current = isActive;
    focusInsideRef.current = false;
    dismissFocusRequestedRef.current = false;
  }, [isActive]);

  const requestDismissFocus = useCallback(() => {
    dismissFocusRequestedRef.current = true;
    if (dismissRef.current) {
      dismissFocusRequestedRef.current = false;
      dismissRef.current.focus();
    }
  }, []);

  return (
    <div
      data-testid="apply-to-machine-run"
      data-status={props.run.status}
      data-tone={view?.tone}
      role={view?.role}
      onFocus={() => {
        focusInsideRef.current = true;
      }}
      onBlur={(event) => {
        const next = event.relatedTarget as Node | null;
        if (!next || !event.currentTarget.contains(next)) focusInsideRef.current = false;
      }}
      className={cn(
        'mx-3 my-2 min-w-0 break-words border',
        view?.tone === 'error' ? 'border-chatroom-status-error/40' : 'border-chatroom-border'
      )}
    >
      {view === null ? (
        <ActiveApplyPanel
          run={props.run}
          cancelRun={props.cancelRun}
          onCancelSettled={requestDismissFocus}
        />
      ) : (
        <TerminalApplyPanel
          run={props.run}
          view={view}
          dismissRun={props.dismissRun}
          returnFocusRef={props.returnFocusRef}
          dismissRef={dismissRef}
        />
      )}
    </div>
  );
}
