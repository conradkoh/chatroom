'use client';

import { formatDocumentCitation } from '@workspace/backend/src/domain/entities/document';
import { useCallback } from 'react';

import { citationAnnouncement } from './documentPresentation';
import { DOCUMENT_CITATION, DOCUMENT_META_LABEL } from './documentStyles';
import { TimelinePlanCopyButton } from '../timeline/TimelinePlanCopyButton';

import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';

export interface DocumentCitationProps {
  documentId: string | null;
  version: number | null;
  /** The group's current version; the resolution note renders only when `version` is older. */
  latestVersion?: number | undefined;
}

// fallow-ignore-next-line complexity
export function DocumentCitation({ documentId, version, latestVersion }: DocumentCitationProps) {
  const { copiedKey, failedKey, copy } = useCopyToClipboard();
  const citation =
    documentId && version !== null ? formatDocumentCitation(documentId, version) : null;
  const copied = copiedKey === 'citation';
  const failed = failedKey === 'citation';
  const onCopy = useCallback(() => {
    if (citation) void copy(citation, 'citation');
  }, [citation, copy]);

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <span className={DOCUMENT_META_LABEL}>Cite as</span>
      {citation ? (
        <span data-testid="document-citation" className={DOCUMENT_CITATION}>
          {citation}
        </span>
      ) : (
        <span className="font-mono text-[10px] text-chatroom-text-muted">Citation unavailable</span>
      )}
      {citation && (
        <TimelinePlanCopyButton
          testId="document-copy-citation"
          label="Copy citation"
          text="Copy"
          copied={copied}
          failed={failed}
          onCopy={onCopy}
          className="h-6 px-1.5"
        />
      )}
      {latestVersion !== undefined && version !== null && version !== latestVersion && (
        <span data-testid="document-citation-resolution" className={DOCUMENT_META_LABEL}>
          {`Resolves to v${latestVersion} (current version)`}
        </span>
      )}
      <span role="status" aria-live="polite" className="sr-only">
        {citationAnnouncement(copied, failed)}
      </span>
    </div>
  );
}
