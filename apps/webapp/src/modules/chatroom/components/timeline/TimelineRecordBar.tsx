'use client';

import { Maximize2 } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';

import { TIMELINE_HANDOFF_OPEN_ICON, TIMELINE_HANDOFF_TRIGGER } from './timelineRowStyles';

export interface TimelineRecordBarProps {
  /** Focus-return target for a row that owns a details dialog (handoff rows pass theirs). */
  buttonRef?: RefObject<HTMLButtonElement | null> | undefined;
  testId: string;
  ariaLabel: string;
  /** The hover tooltip: the plain-language action. */
  title: string;
  /** The id of the element describing the bar (only used when `hasPreview`). */
  previewId?: string | undefined;
  /** Whether the bar has a summary worth pointing at with `aria-describedby`. */
  hasPreview: boolean;
  onOpen: () => void;
  /** Leading content: a plan summary, a plain preview, or a document label. */
  summary: ReactNode;
  /** Trailing meta cluster: a timestamp, plus the document version chip. */
  meta: ReactNode;
}

/**
 * The one record-bar shell shared by handoff, plan, grounding and document rows: a single
 * full-width button that opens a details dialog. It never changes the row height; the full
 * content is shown only in the dialog.
 */
export function TimelineRecordBar({
  buttonRef,
  testId,
  ariaLabel,
  title,
  previewId,
  hasPreview,
  onOpen,
  summary,
  meta,
}: TimelineRecordBarProps) {
  return (
    <button
      ref={buttonRef}
      type="button"
      data-testid={testId}
      aria-haspopup="dialog"
      aria-label={ariaLabel}
      title={title}
      aria-describedby={hasPreview ? previewId : undefined}
      onClick={onOpen}
      className={TIMELINE_HANDOFF_TRIGGER}
    >
      <Maximize2 size={14} aria-hidden="true" className={TIMELINE_HANDOFF_OPEN_ICON} />
      {summary}
      {meta}
    </button>
  );
}
