'use client';

import type { EphemeralStartStepState } from '@workspace/backend/src/domain/entities/ephemeral-start';
import { initialSteps } from '@workspace/backend/src/domain/entities/ephemeral-start';
import type { EphemeralStartRecord } from '@workspace/backend/src/domain/usecase/ephemeral-start/request';
import { Check, Loader2, Minus, Square, X } from 'lucide-react';

import { RUN_PRIMARY_BUTTON, RUN_SECONDARY_BUTTON } from './runInChatroomButtonStyles';
import {
  ERROR_CATEGORY_FALLBACK,
  ERROR_CATEGORY_LABELS,
  STEP_FALLBACK,
  STEP_LABELS,
  STEP_STATE_LABELS,
  WAITING_COPY,
} from './runInChatroomCopy';

import { InlineFeedback } from '@/components/inline-feedback';

const STEP_ICON = {
  pending: { Icon: Square, className: 'text-chatroom-text-muted' },
  running: {
    Icon: Loader2,
    className: 'text-chatroom-status-info animate-spin motion-reduce:animate-none',
  },
  succeeded: { Icon: Check, className: 'text-chatroom-status-success' },
  failed: { Icon: X, className: 'text-chatroom-status-error' },
  skipped: { Icon: Minus, className: 'text-chatroom-text-muted' },
} as const satisfies Record<EphemeralStartStepState, { Icon: typeof Square; className: string }>;

const STEP_WORD = {
  pending: 'text-chatroom-text-muted',
  running: 'text-chatroom-status-info',
  succeeded: 'text-chatroom-text-secondary',
  failed: 'text-chatroom-status-error',
  skipped: 'text-chatroom-text-muted',
} as const satisfies Record<EphemeralStartStepState, string>;

const STEP_LABEL = {
  pending: 'text-chatroom-text-muted',
  running: 'text-chatroom-text-primary font-bold',
  succeeded: 'text-chatroom-text-primary',
  failed: 'text-chatroom-status-error',
  skipped: 'text-chatroom-text-muted',
} as const satisfies Record<EphemeralStartStepState, string>;

function stepLabel(id: string): string {
  return (STEP_LABELS as Record<string, string>)[id] ?? STEP_FALLBACK;
}

function errorLabel(category: string): string {
  return (ERROR_CATEGORY_LABELS as Record<string, string>)[category] ?? ERROR_CATEGORY_FALLBACK;
}

interface EphemeralSetupProgressProps {
  record: EphemeralStartRecord | null;
  onClose: () => void;
  onRetry: () => void;
  retrying: boolean;
  /** A run-level error that is not part of the request record. */
  notice?: string | null;
  retryError?: string | null;
}

/** The waiting and failure phase. The record is the only source of step state. */
// fallow-ignore-next-line complexity
export function EphemeralSetupProgress({
  record,
  onClose,
  onRetry,
  retrying,
  notice = null,
  retryError = null,
}: EphemeralSetupProgressProps) {
  const failed = record?.status === 'failed' || record?.status === 'timed_out';
  const steps = record?.steps ?? initialSteps();

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pt-4 pb-3">
        <h3 className="text-sm font-bold uppercase tracking-wider text-chatroom-text-primary">
          {WAITING_COPY.heading}
        </h3>
        <p className="mt-1 text-xs text-chatroom-text-muted">{WAITING_COPY.subline}</p>

        {failed && record?.errorCategory && (
          <div
            data-testid="run-setup-failure"
            data-category={record.errorCategory}
            className="mt-3"
          >
            <InlineFeedback
              feedback={{
                id: 1,
                tone: 'error',
                title: errorLabel(record.errorCategory),
                message: record.errorMessage,
              }}
            />
            {record.failedStep && (
              <p
                data-testid="run-failed-step"
                className="mt-2 text-[10px] uppercase tracking-wide text-chatroom-text-muted"
              >
                {WAITING_COPY.failedStepPrefix} {stepLabel(record.failedStep)}
              </p>
            )}
          </div>
        )}

        {notice && (
          <p data-testid="run-error" className="mt-3 text-xs text-chatroom-status-error">
            {notice}
          </p>
        )}

        <ol data-testid="run-steps" className="mt-4">
          {steps.map((step) => {
            const { Icon, className } = STEP_ICON[step.state];
            return (
              <li
                key={step.id}
                data-testid={`run-step-${step.id}`}
                data-state={step.state}
                className="flex min-h-10 items-center gap-2.5 border-b border-chatroom-border py-2.5 last:border-b-0"
              >
                <Icon size={14} aria-hidden className={`shrink-0 ${className}`} />
                <span className={`min-w-0 flex-1 text-xs ${STEP_LABEL[step.state]}`}>
                  {stepLabel(step.id)}
                </span>
                <span
                  className={`shrink-0 text-[10px] uppercase tracking-wide ${STEP_WORD[step.state]}`}
                >
                  {STEP_STATE_LABELS[step.state]}
                </span>
              </li>
            );
          })}
        </ol>

        <p className="mt-3 text-xs text-chatroom-text-muted">{WAITING_COPY.note}</p>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t-2 border-chatroom-border-strong p-4">
        {retryError && (
          <p data-testid="run-retry-error" className="w-full text-xs text-chatroom-status-error">
            {retryError}
          </p>
        )}
        <button
          type="button"
          onClick={onClose}
          className={failed ? RUN_SECONDARY_BUTTON : `ml-auto ${RUN_SECONDARY_BUTTON}`}
        >
          {WAITING_COPY.close}
        </button>
        {failed && (
          <button
            type="button"
            data-testid="run-retry"
            onClick={onRetry}
            disabled={retrying}
            className={`ml-auto ${RUN_PRIMARY_BUTTON}`}
          >
            {WAITING_COPY.tryAgain}
          </button>
        )}
      </div>
    </>
  );
}

/** Boundary fallback for the progress read: the dialog stays usable and can be retried. */
export function ProgressFallback({
  onRetry,
  onClose,
}: {
  onRetry: () => void;
  onClose: () => void;
}) {
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col px-4 pt-4 pb-3">
        <p className="text-sm font-bold text-chatroom-text-primary">
          Could not load setup progress
        </p>
        <p className="mt-1 text-xs text-chatroom-text-muted">
          Check your connection and try again.
        </p>
        <button type="button" onClick={onRetry} className={`mt-3 ${RUN_SECONDARY_BUTTON}`}>
          Try again
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t-2 border-chatroom-border-strong p-4">
        <button type="button" onClick={onClose} className={`ml-auto ${RUN_SECONDARY_BUTTON}`}>
          {WAITING_COPY.close}
        </button>
      </div>
    </>
  );
}
