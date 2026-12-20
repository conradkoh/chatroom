'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionMutation } from 'convex-helpers/react/sessions';
import { AlertCircle, Loader2 } from 'lucide-react';
import { useCallback, useState, type ReactNode } from 'react';

import { ErrorBoundary } from '../ErrorBoundary';
import {
  CHILD_ACTIONS,
  EPHEMERAL_CHILD_FEEDBACK,
  EPHEMERAL_CREDENTIAL_WARNING_LABELS,
} from './ephemeralCopy';
import {
  useEphemeralSetupHeaderRead,
  type EphemeralSetupHeaderPhase,
  type EphemeralSetupHeaderRead,
} from './useEphemeralSetupHeaderRead';
import {
  EphemeralSetupFailedStep,
  EphemeralSetupFailure,
  EphemeralSetupStepList,
} from '../run-in-chatroom/EphemeralSetupStepList';
import {
  RUN_PRIMARY_BUTTON,
  RUN_SECONDARY_BUTTON,
} from '../run-in-chatroom/runInChatroomButtonStyles';
import { PROGRESS_FALLBACK_COPY, WAITING_COPY } from '../run-in-chatroom/runInChatroomCopy';

import { InlineFeedback } from '@/components/inline-feedback';
import { Skeleton } from '@/components/ui/skeleton';
import { useFeedback } from '@/hooks/useFeedback';

const SECTION_CLASS =
  'shrink-0 max-h-[50%] overflow-y-auto overscroll-contain border-b-2 border-chatroom-border bg-chatroom-bg-surface @container';
const INNER_CLASS =
  'flex flex-col gap-1 px-3 py-2 @lg:flex-row @lg:items-start @lg:gap-4 @lg:px-4 @lg:py-3';
const HEADING_BLOCK_CLASS = 'flex min-w-0 items-center gap-1.5 @lg:w-56 @lg:shrink-0';
const HEADING_CLASS =
  'text-[11px] leading-4 font-bold uppercase tracking-wide text-chatroom-text-primary @lg:text-xs @lg:leading-4';
const SUBLINE_CLASS =
  'text-[10px] leading-3 text-chatroom-text-muted @lg:text-[11px] @lg:leading-4';
const BODY_CLASS = 'flex min-w-0 flex-1 flex-col gap-1 @lg:gap-2';
const BUTTON_HEIGHT = 'min-h-9 justify-center @lg:min-h-8';

type HeaderPhase = 'loading' | 'error' | EphemeralSetupHeaderPhase;

function HeaderShell({
  phase,
  busy,
  children,
}: {
  phase: HeaderPhase;
  busy?: boolean;
  children: ReactNode;
}) {
  const failed = phase === 'error' || phase === 'failed';
  const showCopy = phase !== 'loading';
  return (
    <section
      data-testid="ephemeral-setup-header"
      data-phase={phase}
      aria-busy={busy || undefined}
      className={SECTION_CLASS}
    >
      <div className={INNER_CLASS}>
        <div className={HEADING_BLOCK_CLASS}>
          {failed ? (
            <AlertCircle size={12} aria-hidden className="shrink-0 text-chatroom-status-error" />
          ) : (
            <Loader2
              size={12}
              aria-hidden
              className="shrink-0 animate-spin text-chatroom-status-info"
            />
          )}
          {showCopy && (
            <div className="min-w-0">
              <h2 className={HEADING_CLASS}>{WAITING_COPY.heading}</h2>
              <p className={SUBLINE_CLASS}>{WAITING_COPY.subline}</p>
            </div>
          )}
        </div>
        <div className={BODY_CLASS}>{children}</div>
      </div>
    </section>
  );
}

function HeaderReadError({ onRetry }: { onRetry: () => void }) {
  return (
    <HeaderShell phase="error">
      <div
        data-testid="setup-header-error"
        role="alert"
        className="flex flex-wrap items-center gap-2 @lg:gap-3"
      >
        <p className="text-[11px] leading-4 font-bold text-chatroom-status-error">
          {PROGRESS_FALLBACK_COPY.title}
        </p>
        <p className="text-[10px] leading-3 text-chatroom-text-muted @lg:text-[11px]">
          {PROGRESS_FALLBACK_COPY.body}
        </p>
        <button
          type="button"
          data-testid="setup-header-try-again"
          onClick={onRetry}
          className={`${RUN_SECONDARY_BUTTON} ${BUTTON_HEIGHT}`}
        >
          {PROGRESS_FALLBACK_COPY.retry}
        </button>
      </div>
    </HeaderShell>
  );
}

function CredentialWarning({
  warning,
}: {
  warning: EphemeralSetupHeaderRead['credentialWarning'];
}) {
  if (warning === undefined) return null;
  return (
    <p
      data-testid="setup-header-credential-warning"
      className="text-[10px] leading-3 text-chatroom-text-muted @lg:text-[11px] @lg:leading-4"
    >
      {EPHEMERAL_CREDENTIAL_WARNING_LABELS[warning]}
    </p>
  );
}

function useSetupRetry(chatroomId: Id<'chatroom_rooms'>) {
  const retrySetup = useSessionMutation(api.chatrooms.retryEphemeralChatroom);
  const { feedback, error, clear } = useFeedback();
  const [retrying, setRetrying] = useState(false);

  const handleRetry = useCallback(() => {
    if (retrying) return;
    clear();
    setRetrying(true);
    void retrySetup({ chatroomId })
      .catch(() => error(EPHEMERAL_CHILD_FEEDBACK.setupRetryFailed))
      .finally(() => setRetrying(false));
  }, [chatroomId, clear, error, retrying, retrySetup]);

  return { retrying, feedback, handleRetry };
}

function RetrySetupButton({ retrying, onClick }: { retrying: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      data-testid="setup-header-retry"
      onClick={onClick}
      disabled={retrying}
      aria-busy={retrying || undefined}
      className={`${RUN_PRIMARY_BUTTON} ${BUTTON_HEIGHT}`}
    >
      {retrying && <Loader2 size={12} className="animate-spin" aria-hidden />}
      {CHILD_ACTIONS.retrySetup}
    </button>
  );
}

function FailedHeaderBody({
  chatroomId,
  read,
}: {
  chatroomId: Id<'chatroom_rooms'>;
  read: EphemeralSetupHeaderRead;
}) {
  const { retrying, feedback, handleRetry } = useSetupRetry(chatroomId);

  return (
    <>
      {read.errorCategory && (
        <EphemeralSetupFailure
          variant="header"
          errorCategory={read.errorCategory}
          errorMessage={read.errorMessage}
        />
      )}
      <div className="flex flex-col gap-1 @lg:flex-row @lg:items-center @lg:justify-between @lg:gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          {read.failedStep && (
            <EphemeralSetupFailedStep failedStep={read.failedStep} variant="header" />
          )}
          <InlineFeedback
            feedback={feedback}
            variant="text"
            data-testid="setup-header-retry-error"
            className="text-[10px] leading-3"
          />
        </div>
        <RetrySetupButton retrying={retrying} onClick={handleRetry} />
      </div>
    </>
  );
}

function EphemeralSetupHeaderBody({ chatroomId }: { chatroomId: Id<'chatroom_rooms'> }) {
  const read = useEphemeralSetupHeaderRead(chatroomId);
  if (read === undefined) {
    return (
      <HeaderShell phase="loading" busy>
        <div data-testid="setup-header-loading" aria-hidden className="w-full @lg:max-w-md">
          <Skeleton className="h-5 w-full" />
        </div>
      </HeaderShell>
    );
  }
  if (read === null) return null;

  return (
    <HeaderShell phase={read.phase}>
      <EphemeralSetupStepList steps={read.steps} variant="header" />
      {read.phase === 'failed' ? (
        <FailedHeaderBody chatroomId={chatroomId} read={read} />
      ) : (
        <CredentialWarning warning={read.credentialWarning} />
      )}
    </HeaderShell>
  );
}

export function EphemeralSetupHeader({ chatroomId }: { chatroomId: Id<'chatroom_rooms'> }) {
  const [retryToken, setRetryToken] = useState(0);
  const handleRetryRead = useCallback(() => setRetryToken((token) => token + 1), []);
  return (
    <ErrorBoundary
      resetKey={String(retryToken)}
      fallback={<HeaderReadError onRetry={handleRetryRead} />}
    >
      <EphemeralSetupHeaderBody key={retryToken} chatroomId={chatroomId} />
    </ErrorBoundary>
  );
}
