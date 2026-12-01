'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { ChevronLeft, FileText } from 'lucide-react';
import { useRef } from 'react';

import { documentSurfaceLabel, type DocumentListEntry } from './documentPresentation';
import { DocumentReader } from './DocumentReader';
import { DocumentTitleBlock } from './DocumentTitleBlock';
import type { DocumentViewerTarget } from './DocumentViewer';

export interface DocumentsViewDetailProps {
  chatroomId: Id<'chatroom_rooms'>;
  entry: DocumentListEntry | null;
  onBack: () => void;
}

export function DocumentsViewDetail({ chatroomId, entry, onBack }: DocumentsViewDetailProps) {
  // One scroll element per mounted pane: whatever branch the CSS shows owns the element the
  // reader reads and writes, so no scroll can land on a hidden copy.
  const scrollRef = useRef<HTMLDivElement>(null);

  if (!entry) {
    return (
      <div
        data-testid="documents-detail-empty"
        className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center"
      >
        <FileText size={24} aria-hidden className="text-chatroom-text-muted opacity-40" />
        <p className="text-xs text-chatroom-text-muted">Select a document to read it here.</p>
      </div>
    );
  }

  // No `expectVersion`: the reader follows the latest version of the selected document.
  const target: DocumentViewerTarget = {
    chatroomId,
    documentId: entry.id,
    label: documentSurfaceLabel(entry),
    kind: entry.kind,
    authorRole: entry.ownerRole,
  };

  return (
    <div data-testid="documents-detail" className="flex h-full min-h-0 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center border-b border-chatroom-border @md:hidden">
        <button
          type="button"
          data-testid="documents-detail-back"
          onClick={onBack}
          className="flex items-center gap-1.5 px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted transition-colors hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-chatroom-accent"
        >
          <ChevronLeft size={14} aria-hidden />
          All documents
        </button>
      </div>
      <header className="flex shrink-0 items-start gap-2 border-b border-chatroom-border px-3 py-2">
        <DocumentTitleBlock
          kind={entry.kind}
          authorRole={entry.ownerRole}
          label={documentSurfaceLabel(entry)}
          titleTestId="documents-detail-title"
          headingLevel="h3"
        />
      </header>
      {/* Keyed by the group: a new selection starts a fresh body at its top, a revise of the
          same document keeps this element (and the reader) as it is. */}
      <div
        key={entry.groupId}
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
        <DocumentReader identity={entry.groupId} target={target} scrollRef={scrollRef} />
      </div>
    </div>
  );
}
