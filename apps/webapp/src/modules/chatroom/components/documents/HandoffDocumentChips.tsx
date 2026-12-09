'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useMemo, useState } from 'react';

import { DocumentCitationChip, documentChipLabel } from './DocumentCitationChip';
import { DocumentViewer, type DocumentViewerTarget } from './DocumentViewer';
import { parseHandoffDocumentCitations } from '../../utils/parseHandoffDocumentCitations';

import { cn } from '@/lib/utils';

export interface HandoffDocumentChipsProps {
  /** The raw handoff content. Chips parse synchronously; nothing is fetched. */
  content: string;
  chatroomId: string;
  /** Spacing only. The row owns layout, gap and wrap. */
  className?: string;
}

/**
 * The cited-document chips of one handoff, below its content.
 *
 * A parent that uses `empty:hidden` depends on the `null` return: an empty wrapper would
 * add a gap where no citation list exists.
 */
export function HandoffDocumentChips({
  content,
  chatroomId,
  className,
}: HandoffDocumentChipsProps) {
  const citations = useMemo(() => parseHandoffDocumentCitations(content), [content]);
  const [target, setTarget] = useState<DocumentViewerTarget | null>(null);
  // Hooks above this line; the empty return below must not skip them.
  if (citations.length === 0) return null;
  return (
    <>
      <div data-testid="handoff-document-chips" className={cn('flex flex-wrap gap-1.5', className)}>
        {citations.map((citation) => (
          <DocumentCitationChip
            key={`${citation.documentId}@${citation.version}`}
            citation={citation}
            onOpen={() =>
              setTarget({
                chatroomId: chatroomId as Id<'chatroom_rooms'>,
                documentId: citation.documentId,
                expectVersion: citation.version,
                label: documentChipLabel(citation),
                ...(citation.kind ? { kind: citation.kind } : {}),
              })
            }
          />
        ))}
      </div>
      {target ? <DocumentViewer isOpen onClose={() => setTarget(null)} target={target} /> : null}
    </>
  );
}
