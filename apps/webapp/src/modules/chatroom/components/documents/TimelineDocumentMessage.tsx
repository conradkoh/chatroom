'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { memo, useCallback, useId, useState } from 'react';

import { documentRowLabel } from './documentPresentation';
import { DOCUMENT_VERSION_CHIP } from './documentStyles';
import { DocumentViewer } from './DocumentViewer';
import type { Message } from '../../types/message';
import { TimelineMessageTimestamp } from '../timeline/TimelineMessageFooter';
import { TimelineRecordBar } from '../timeline/TimelineRecordBar';
import {
  TIMELINE_BAR_META_PLAIN,
  TIMELINE_PLAN_SUMMARY_COLUMN,
  TIMELINE_PLAN_SUMMARY_TITLE,
  TIMELINE_ROW_BORDER,
  TIMELINE_ROW_ROOT,
} from '../timeline/timelineRowStyles';
import { TimelineTeamMessageHeader } from '../timeline/TimelineTeamMessageHeader';

/**
 * A document's timeline row: an always-collapsed record bar (kind badge, author, frozen
 * label, version, timestamp) that opens the shared read-only viewer. The bar never reads
 * the document, so it renders synchronously and costs nothing in the feed.
 */
// fallow-ignore-next-line complexity
export const TimelineDocumentMessage = memo(function TimelineDocumentMessage({
  message,
  chatroomId,
}: {
  message: Message;
  chatroomId: string;
}) {
  const previewId = useId();
  const [viewerOpen, setViewerOpen] = useState(false);
  const [viewerMounted, setViewerMounted] = useState(false);
  const label = documentRowLabel(message);
  const version = message.documentVersion;
  const open = useCallback(() => {
    setViewerMounted(true);
    setViewerOpen(true);
  }, []);

  return (
    <div
      className={`${TIMELINE_ROW_BORDER} bg-transparent ${TIMELINE_ROW_ROOT}`}
      data-testid="timeline-team-message"
      data-message-type="document"
    >
      <TimelineTeamMessageHeader message={message} flush />
      <TimelineRecordBar
        testId="timeline-document-trigger"
        ariaLabel={`Show full document: ${label}`}
        title="Show full document"
        previewId={previewId}
        hasPreview
        onOpen={open}
        summary={
          <span className={TIMELINE_PLAN_SUMMARY_COLUMN}>
            <span
              id={previewId}
              data-testid="timeline-document-label"
              title={label}
              className={TIMELINE_PLAN_SUMMARY_TITLE}
            >
              {label}
            </span>
          </span>
        }
        meta={
          <span className={TIMELINE_BAR_META_PLAIN}>
            {version !== undefined && (
              <span data-testid="timeline-document-version" className={DOCUMENT_VERSION_CHIP}>
                v{version}
              </span>
            )}
            <TimelineMessageTimestamp creationTime={message._creationTime} />
          </span>
        }
      />
      {viewerMounted && (
        <DocumentViewer
          isOpen={viewerOpen}
          onClose={() => setViewerOpen(false)}
          target={{
            chatroomId: chatroomId as Id<'chatroom_rooms'>,
            documentId: message.documentId ?? '',
            ...(version !== undefined ? { expectVersion: version } : {}),
            label,
            kind: message.documentKind,
            authorRole: message.senderRole,
          }}
        />
      )}
    </div>
  );
});
