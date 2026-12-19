'use client';

import { initialSteps } from '@workspace/backend/src/domain/entities/ephemeral-start';
import type { EphemeralStartRecord } from '@workspace/backend/src/domain/usecase/ephemeral-start/request';

import { EphemeralSetupFailure, EphemeralSetupStepList } from './EphemeralSetupStepList';
import { RUN_PRIMARY_BUTTON, RUN_SECONDARY_BUTTON } from './runInChatroomButtonStyles';
import { PROGRESS_FALLBACK_COPY, WAITING_COPY } from './runInChatroomCopy';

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
          <EphemeralSetupFailure
            variant="dialog"
            errorCategory={record.errorCategory}
            errorMessage={record.errorMessage}
            failedStep={record.failedStep}
          />
        )}

        {notice && (
          <p data-testid="run-error" className="mt-3 text-xs text-chatroom-status-error">
            {notice}
          </p>
        )}

        <EphemeralSetupStepList steps={steps} variant="dialog" />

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
          {PROGRESS_FALLBACK_COPY.title}
        </p>
        <p className="mt-1 text-xs text-chatroom-text-muted">{PROGRESS_FALLBACK_COPY.body}</p>
        <button type="button" onClick={onRetry} className={`mt-3 ${RUN_SECONDARY_BUTTON}`}>
          {PROGRESS_FALLBACK_COPY.retry}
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
