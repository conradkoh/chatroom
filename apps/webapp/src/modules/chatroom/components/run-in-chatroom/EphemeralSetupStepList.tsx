'use client';

import type {
  EphemeralStartError,
  EphemeralStartStepId,
  EphemeralStartStepState,
} from '@workspace/backend/src/domain/entities/ephemeral-start';
import { Check, Loader2, Minus, Square, X } from 'lucide-react';

import {
  ERROR_CATEGORY_FALLBACK,
  ERROR_CATEGORY_LABELS,
  STEP_FALLBACK,
  STEP_LABELS,
  STEP_STATE_LABELS,
  WAITING_COPY,
} from './runInChatroomCopy';

import { InlineFeedback } from '@/components/inline-feedback';

export type EphemeralSetupStep = { id: string; state: EphemeralStartStepState };
export type EphemeralSetupVariant = 'dialog' | 'header';

const STEP_ICON = {
  pending: { Icon: Square, className: 'text-chatroom-text-muted' },
  running: { Icon: Loader2, className: 'text-chatroom-status-info animate-spin' },
  succeeded: { Icon: Check, className: 'text-chatroom-status-success' },
  failed: { Icon: X, className: 'text-chatroom-status-error' },
  skipped: { Icon: Minus, className: 'text-chatroom-text-muted' },
} as const;

const STEP_WORD = {
  pending: 'text-chatroom-text-muted',
  running: 'text-chatroom-status-info',
  succeeded: 'text-chatroom-text-secondary',
  failed: 'text-chatroom-status-error',
  skipped: 'text-chatroom-text-muted',
} as const;

const STEP_LABEL = {
  pending: 'text-chatroom-text-muted',
  running: 'text-chatroom-text-primary font-bold',
  succeeded: 'text-chatroom-text-primary',
  failed: 'text-chatroom-status-error',
  skipped: 'text-chatroom-text-muted',
} as const;

const ICON_SIZE: Record<EphemeralSetupVariant, number> = { dialog: 14, header: 12 };

const LIST_CLASS: Record<EphemeralSetupVariant, string> = {
  dialog: 'mt-4',
  header: 'flex flex-col @lg:flex-row @lg:items-center @lg:gap-3',
};

const ROW_CLASS: Record<EphemeralSetupVariant, string> = {
  dialog:
    'flex min-h-10 items-center gap-2.5 border-b border-chatroom-border py-2.5 last:border-b-0',
  header: 'flex min-h-5 flex-1 items-center gap-2 @lg:min-h-0',
};

const LABEL_CLASS: Record<EphemeralSetupVariant, string> = {
  dialog: 'min-w-0 flex-1 text-xs',
  header: 'min-w-0 flex-1 text-[10px] leading-3',
};

const WORD_CLASS: Record<EphemeralSetupVariant, string> = {
  dialog: 'shrink-0 text-[10px] uppercase tracking-wide',
  header: 'shrink-0 text-[9px] leading-3 uppercase tracking-wide',
};

function setupStepLabel(id: string): string {
  return (STEP_LABELS as Record<string, string>)[id] ?? STEP_FALLBACK;
}

function setupErrorLabel(category: string): string {
  return (ERROR_CATEGORY_LABELS as Record<string, string>)[category] ?? ERROR_CATEGORY_FALLBACK;
}

export function EphemeralSetupStepList({
  steps,
  variant,
}: {
  steps: readonly EphemeralSetupStep[];
  variant: EphemeralSetupVariant;
}) {
  return (
    <ol data-testid="run-steps" className={LIST_CLASS[variant]}>
      {steps.map((step) => {
        const { Icon, className } = STEP_ICON[step.state];
        return (
          <li
            key={step.id}
            data-testid={`run-step-${step.id}`}
            data-state={step.state}
            className={ROW_CLASS[variant]}
          >
            <Icon size={ICON_SIZE[variant]} aria-hidden className={`shrink-0 ${className}`} />
            <span className={`${LABEL_CLASS[variant]} ${STEP_LABEL[step.state]}`}>
              {setupStepLabel(step.id)}
            </span>
            <span className={`${WORD_CLASS[variant]} ${STEP_WORD[step.state]}`}>
              {STEP_STATE_LABELS[step.state]}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function EphemeralSetupFailedStep({
  failedStep,
  variant,
}: {
  failedStep: string;
  variant: EphemeralSetupVariant;
}) {
  return (
    <p
      data-testid="run-failed-step"
      className={
        variant === 'dialog'
          ? 'mt-2 text-[10px] uppercase tracking-wide text-chatroom-text-muted'
          : 'text-[10px] leading-3 uppercase tracking-wide text-chatroom-text-muted'
      }
    >
      {WAITING_COPY.failedStepPrefix} {setupStepLabel(failedStep)}
    </p>
  );
}

// fallow-ignore-next-line complexity
export function EphemeralSetupFailure({
  errorCategory,
  errorMessage,
  failedStep,
  variant,
}: {
  errorCategory: EphemeralStartError | string;
  errorMessage: string | undefined;
  failedStep?: EphemeralStartStepId | string | undefined;
  variant: EphemeralSetupVariant;
}) {
  return (
    <div
      data-testid="run-setup-failure"
      data-category={errorCategory}
      className={variant === 'dialog' ? 'mt-3' : undefined}
    >
      <InlineFeedback
        feedback={{
          id: 1,
          tone: 'error',
          title: setupErrorLabel(errorCategory),
          message: errorMessage,
        }}
        className={variant === 'header' ? 'p-2 @lg:p-3' : undefined}
      />
      {variant === 'dialog' && failedStep && (
        <EphemeralSetupFailedStep failedStep={failedStep} variant="dialog" />
      )}
    </div>
  );
}
