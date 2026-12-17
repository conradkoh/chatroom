'use client';

import { memo } from 'react';

import { CopyButton } from '@/modules/chatroom/components/CopyButton';
import { chatroomLabelClassName } from '@/modules/chatroom/components/shared/industrialDialogStyles';

export interface PromptRecordArtifactSectionProps {
  /** `prompt-record-system` | `prompt-record-delivery` | `prompt-record-template` */
  testId: string;
  title: string;
  /** Provenance words joined with ` · `; `''` renders no meta line. Never artifact text. */
  meta: string;
  /** Present only for a captured artifact; rendered and copied verbatim. */
  text: string | null;
  /** Present only when `text` is null. */
  emptyMessage: string;
  /** Compact copy label, e.g. `system prompt` (button title becomes `Copy system prompt`). */
  copyLabel: string;
}

/**
 * One artifact pane, rendered three times in fixed order. Captured text is
 * verbatim (no trim, clamp, markdown or highlighting) and the identical string is
 * handed to `CopyButton`; an absent artifact renders its explicit line and no copy
 * control.
 */
export const PromptRecordArtifactSection = memo(function PromptRecordArtifactSection({
  testId,
  title,
  meta,
  text,
  emptyMessage,
  copyLabel,
}: PromptRecordArtifactSectionProps) {
  return (
    <section data-testid={testId} className="border border-chatroom-border bg-chatroom-bg-primary">
      <div className="sticky top-9 z-10 flex items-start justify-between gap-3 border-b border-chatroom-border bg-chatroom-bg-primary px-3 py-2 sm:top-0">
        <div className="min-w-0">
          <h3 className={`${chatroomLabelClassName} text-chatroom-text-primary`}>{title}</h3>
          {meta !== '' && (
            <p
              data-testid={`${testId}-meta`}
              className="mt-0.5 flex flex-wrap items-center gap-x-1.5 font-mono text-[10px] leading-4 text-chatroom-text-muted"
            >
              {meta}
            </p>
          )}
        </div>
        {text !== null && (
          <CopyButton
            text={text}
            label={copyLabel}
            copiedLabel="Copied!"
            variant="compact"
            className="shrink-0"
          />
        )}
      </div>
      {text !== null ? (
        <pre
          data-testid={`${testId}-text`}
          className="m-0 overflow-x-hidden whitespace-pre-wrap [overflow-wrap:anywhere] break-words bg-chatroom-bg-secondary p-3 font-mono text-[11px] leading-relaxed text-chatroom-text-secondary"
        >
          {text}
        </pre>
      ) : (
        <p data-testid={`${testId}-empty`} className="px-3 py-3 text-sm text-chatroom-text-muted">
          {emptyMessage}
        </p>
      )}
    </section>
  );
});
