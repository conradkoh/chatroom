'use client';

import { memo, useCallback, useId, useMemo, useRef, useState, type RefObject } from 'react';

import { TimelineFileAttachments } from './TimelineFileAttachments';
import { TimelineHandoffDetailsDialog } from './TimelineHandoffDetailsDialog';
import { TimelineMessageFooter, TimelineMessageTimestamp } from './TimelineMessageFooter';
import { TimelineSenderAgentLine } from './TimelineMessageIdentity';
import { TimelinePlanSummary } from './TimelinePlanSummary';
import { TimelineRecordBar } from './TimelineRecordBar';
import {
  TIMELINE_BAR_META_PLAIN,
  TIMELINE_HANDOFF_BODY,
  TIMELINE_HANDOFF_CHIPS,
  TIMELINE_HANDOFF_CHIPS_ROW,
  TIMELINE_HANDOFF_META,
  TIMELINE_HANDOFF_META_DURATION_SLOT,
  TIMELINE_HANDOFF_META_TIME_ROW,
  TIMELINE_HANDOFF_PREVIEW_TEXT,
  TIMELINE_HANDOFF_TRIGGER_LABEL,
  TIMELINE_MESSAGE_BODY,
  TIMELINE_ROW_BORDER,
  TIMELINE_ROW_ROOT,
} from './timelineRowStyles';
import { TimelineTeamMessageBody } from './TimelineTeamMessageBody';
import { TimelineTeamMessageHeader } from './TimelineTeamMessageHeader';
import { MessageAttachmentChips } from '../../attachments';
import { getHandoffPreviewText } from '../../timeline/handoffPreview';
import { getPlanSummary, type PlanSummary } from '../../timeline/planSummary';
import type { Message, SenderAgentSnapshot } from '../../types/message';
import { HandoffDocumentChips } from '../documents/HandoffDocumentChips';
import { TimelineDocumentMessage } from '../documents/TimelineDocumentMessage';

import { cn } from '@/lib/utils';

/** The preview (or the empty label) of a collapsed bar. Plan rows replace the preview with the plan summary. */
function HandoffTriggerSummary({
  preview,
  previewId,
  planSummary,
}: {
  preview: string;
  previewId: string;
  /** Set for plan rows; replaces the preview/label region. */
  planSummary?: PlanSummary | null;
}) {
  return planSummary ? (
    <TimelinePlanSummary summary={planSummary} previewId={previewId} />
  ) : preview ? (
    <span
      id={previewId}
      data-testid="timeline-handoff-preview"
      className={TIMELINE_HANDOFF_PREVIEW_TEXT}
    >
      {preview}
    </span>
  ) : (
    <span className={TIMELINE_HANDOFF_TRIGGER_LABEL}>Show full handoff</span>
  );
}

/** The meta cluster of a collapsed bar. Handoffs get the two-line meta column; other rows keep their pre-PR single-line meta. */
function HandoffTriggerMeta({
  type,
  senderAgent,
  creationTime,
  handoffDurationMs,
  handoffDurationSlow,
}: {
  type: string;
  senderAgent: SenderAgentSnapshot | undefined;
  creationTime: number;
  handoffDurationMs?: number;
  /** Whether the duration is much longer than others in the loaded window (orange). */
  handoffDurationSlow?: boolean;
}) {
  return type === 'handoff' ? (
    <span data-testid="timeline-handoff-meta" className={TIMELINE_HANDOFF_META}>
      <span className={TIMELINE_HANDOFF_META_TIME_ROW}>
        <TimelineMessageTimestamp
          creationTime={creationTime}
          handoffDurationMs={handoffDurationMs}
          handoffDurationSlow={handoffDurationSlow}
          alignDuration
          durationSlotClassName={TIMELINE_HANDOFF_META_DURATION_SLOT}
        />
      </span>
      <TimelineSenderAgentLine type={type} senderAgent={senderAgent} placement="bar" />
    </span>
  ) : (
    <span className={TIMELINE_BAR_META_PLAIN}>
      <TimelineMessageTimestamp
        creationTime={creationTime}
        handoffDurationMs={handoffDurationMs}
        handoffDurationSlow={handoffDurationSlow}
      />
    </span>
  );
}

type TriggerAttributes = {
  label: string;
  ariaLabel: string;
  testId: string;
  hasPreview: boolean;
};

function handoffTriggerAttributes(preview: string): TriggerAttributes {
  return {
    label: 'Show full handoff',
    ariaLabel: 'Show full handoff',
    testId: 'timeline-handoff-trigger',
    hasPreview: preview !== '',
  };
}

function planTriggerAttributes(planSummary: PlanSummary): TriggerAttributes {
  return {
    label: 'Show full plan',
    ariaLabel:
      planSummary.kind === 'structured' ? `Show full plan: ${planSummary.title}` : 'Show full plan',
    testId: 'timeline-plan-trigger',
    hasPreview: planSummary.kind === 'structured' || planSummary.text !== '',
  };
}

function groundingTriggerAttributes(preview: string): TriggerAttributes {
  return {
    label: 'Show full grounding',
    ariaLabel: 'Show full grounding',
    testId: 'timeline-grounding-trigger',
    hasPreview: preview !== '',
  };
}

/** Trigger attributes: plan/grounding rows get their own label/testid, handoffs keep the preview-driven attributes. */
function getTriggerAttributes(
  type: string,
  planSummary: PlanSummary | null | undefined,
  preview: string
): TriggerAttributes {
  if (type === 'grounding') return groundingTriggerAttributes(preview);
  if (!planSummary) return handoffTriggerAttributes(preview);
  return planTriggerAttributes(planSummary);
}

/**
 * Summary bar of a collapsible handoff or plan row. A single full-width button that opens the
 * details dialog. It never changes the row height: the full content is shown only in the dialog.
 */
function TimelineHandoffTrigger({
  buttonRef,
  preview,
  previewId,
  planSummary,
  type,
  senderAgent,
  creationTime,
  handoffDurationMs,
  handoffDurationSlow,
  onOpen,
}: {
  buttonRef: RefObject<HTMLButtonElement | null>;
  /** getHandoffPreviewText output; '' when the content has no visible text. Handoffs only. */
  preview: string;
  previewId: string;
  /** Set for plan rows; replaces the handoff preview and changes the trigger attributes. */
  planSummary?: PlanSummary | null;
  type: string;
  senderAgent: SenderAgentSnapshot | undefined;
  creationTime: number;
  handoffDurationMs?: number;
  handoffDurationSlow?: boolean;
  onOpen: () => void;
}) {
  const { label, ariaLabel, testId, hasPreview } = getTriggerAttributes(type, planSummary, preview);
  return (
    <TimelineRecordBar
      buttonRef={buttonRef}
      testId={testId}
      ariaLabel={ariaLabel}
      title={label}
      previewId={previewId}
      hasPreview={hasPreview}
      onOpen={onOpen}
      summary={
        <HandoffTriggerSummary preview={preview} previewId={previewId} planSummary={planSummary} />
      }
      meta={
        <HandoffTriggerMeta
          type={type}
          senderAgent={senderAgent}
          creationTime={creationTime}
          handoffDurationMs={handoffDurationMs}
          handoffDurationSlow={handoffDurationSlow}
        />
      }
    />
  );
}

export interface TimelineTeamMessageProps {
  message: Message;
  chatroomId: string;
  /** Elapsed time since the previous message in the timeline. */
  handoffDurationMs?: number;
  /** Whether the duration is much longer than others in the loaded window (orange). */
  handoffDurationSlow?: boolean;
  /**
   * When true the row is a summary bar that opens a details dialog, with a 2-line
   * plain-text preview. Used for agent-to-agent traffic in the conversation feed.
   * Eager rows (user involved) leave it unset and render in full inline.
   */
  collapsible?: boolean;
}

/**
 * Cited-document chips, for handoff rows only. The citation list is a handoff convention;
 * a plan, grounding, notice or plain message never produces a chip row from the same text.
 */
function HandoffDocumentChipsForMessage({
  message,
  chatroomId,
  className,
}: {
  message: Message;
  chatroomId: string;
  className?: string;
}) {
  if (message.type !== 'handoff') return null;
  return (
    <HandoffDocumentChips content={message.content} chatroomId={chatroomId} className={className} />
  );
}

/** Routes a document row to its own record renderer; every other type keeps today's path. */
export const TimelineTeamMessage = memo(function TimelineTeamMessage(
  props: TimelineTeamMessageProps
) {
  if (props.message.type === 'document') {
    return <TimelineDocumentMessage message={props.message} chatroomId={props.chatroomId} />;
  }
  return <TimelineTeamMessageContent {...props} />;
});

/** Today's implementation, unchanged apart from importing the shared header. */
const TimelineTeamMessageContent = memo(function TimelineTeamMessageContent({
  message,
  chatroomId,
  handoffDurationMs,
  handoffDurationSlow,
  collapsible,
}: TimelineTeamMessageProps) {
  const previewId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  // Mount the dialog on first open and keep it mounted, so the markdown body is
  // parsed only for rows whose details were actually read.
  const [detailsMounted, setDetailsMounted] = useState(false);
  // Only collapsible rows pay for a summary. Plans get the structured summary; handoffs get the text preview.
  const planSummary = useMemo(
    () => (collapsible && message.type === 'plan' ? getPlanSummary(message.content) : null),
    [collapsible, message.type, message.content]
  );
  const preview = useMemo(
    () => (collapsible && message.type !== 'plan' ? getHandoffPreviewText(message.content) : ''),
    [collapsible, message.type, message.content]
  );

  // State flips only. Do not add scrollTo/scrollIntoView or scroll-controller calls here.
  const handleOpenDetails = useCallback(() => {
    setDetailsMounted(true);
    setDetailsOpen(true);
  }, []);

  return (
    <div
      className={`${TIMELINE_ROW_BORDER} bg-transparent ${TIMELINE_ROW_ROOT}`}
      data-testid="timeline-team-message"
      data-message-type={message.type}
    >
      <TimelineTeamMessageHeader message={message} flush={collapsible} />

      {collapsible ? (
        <>
          <div className={TIMELINE_HANDOFF_BODY}>
            <div
              data-testid="timeline-handoff-chips"
              className={cn(TIMELINE_HANDOFF_CHIPS, TIMELINE_HANDOFF_CHIPS_ROW)}
            >
              <HandoffDocumentChipsForMessage message={message} chatroomId={chatroomId} />
              <MessageAttachmentChips message={message} />
              <TimelineFileAttachments files={message.attachedFiles} showMedia={false} />
            </div>
            <TimelineHandoffTrigger
              buttonRef={triggerRef}
              preview={preview}
              previewId={previewId}
              planSummary={planSummary}
              type={message.type}
              senderAgent={message.senderAgent}
              creationTime={message._creationTime}
              handoffDurationMs={handoffDurationMs}
              handoffDurationSlow={handoffDurationSlow}
              onOpen={handleOpenDetails}
            />
          </div>
          {detailsMounted && (
            <TimelineHandoffDetailsDialog
              message={message}
              chatroomId={chatroomId}
              open={detailsOpen}
              onOpenChange={setDetailsOpen}
              finalFocusRef={triggerRef}
              handoffDurationMs={handoffDurationMs}
              handoffDurationSlow={handoffDurationSlow}
            />
          )}
        </>
      ) : (
        <div className={cn('px-4 py-3', TIMELINE_MESSAGE_BODY)}>
          <HandoffDocumentChipsForMessage
            message={message}
            chatroomId={chatroomId}
            className="mb-2"
          />
          <TimelineTeamMessageBody message={message} />
          <div className="mt-2 empty:hidden">
            <MessageAttachmentChips message={message} />
          </div>
          <TimelineFileAttachments files={message.attachedFiles} showMedia className="mt-2" />
          <TimelineMessageFooter
            message={message}
            displayContent={message.content}
            handoffDurationMs={handoffDurationMs}
            handoffDurationSlow={handoffDurationSlow}
          />
        </div>
      )}
    </div>
  );
});
