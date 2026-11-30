'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { FileText } from 'lucide-react';
import { useState } from 'react';

import { ErrorBoundary } from '../ErrorBoundary';
import { documentSurfaceLabel, type DocumentListEntry } from './documentPresentation';
import { DocumentsListModal, DOCUMENTS_LIST_LIMIT } from './DocumentsListModal';
import { DocumentsListSkeleton, DocumentsRow } from './DocumentsListParts';
import { DOCUMENT_RETRY_CONTROL } from './documentStyles';
import { DocumentViewer, type DocumentViewerTarget } from './DocumentViewer';
import { SIDEBAR_PREVIEW_LIMIT, SidebarSection } from '../sidebar/SidebarSection';

import { InlineFeedback } from '@/components/inline-feedback';

/**
 * The room's documents surface: the newest documents of the addressed room, read
 * reactively from `documents.list`, opening the shared read-only viewer. The
 * failure boundary is local, so a broken read never takes the room down.
 */
export function DocumentsPanel({ chatroomId }: { chatroomId: Id<'chatroom_rooms'> }) {
  const [attempt, setAttempt] = useState(0);
  return (
    <div data-testid="documents-sidebar-section">
      <ErrorBoundary
        resetKey={String(attempt)}
        fallback={<DocumentsPanelError onRetry={() => setAttempt((value) => value + 1)} />}
      >
        <DocumentsPanelData chatroomId={chatroomId} />
      </ErrorBoundary>
    </div>
  );
}

// Framework composition: one component owns the room read, the dialog pair and the viewer.
// fallow-ignore-next-line complexity
function DocumentsPanelData({ chatroomId }: { chatroomId: Id<'chatroom_rooms'> }) {
  const documents = useSessionQuery(api.documents.list, {
    chatroomId,
    limit: DOCUMENTS_LIST_LIMIT,
  }) as DocumentListEntry[] | undefined;
  const [listOpen, setListOpen] = useState(false);
  const [viewerTarget, setViewerTarget] = useState<DocumentViewerTarget | null>(null);
  const [viewerOpen, setViewerOpen] = useState(false);

  const rows = documents ?? [];
  const loading = documents === undefined;
  const capped = rows.length >= DOCUMENTS_LIST_LIMIT;

  /** One dialog at a time: the list closes so the viewer owns focus, Escape and the backdrop. */
  const openDocument = (entry: DocumentListEntry) => {
    setListOpen(false);
    setViewerTarget({
      chatroomId,
      documentId: entry.id,
      expectVersion: entry.version,
      label: documentSurfaceLabel(entry),
      kind: entry.kind,
      authorRole: entry.ownerRole,
    });
    setViewerOpen(true);
  };

  return (
    <>
      <SidebarSection.Root
        title="Documents"
        count={rows.length}
        countLabel={loading ? '…' : capped ? `${DOCUMENTS_LIST_LIMIT}+` : undefined}
        icon={FileText}
        iconClassName="text-chatroom-text-muted"
        emptyMessage={loading ? undefined : 'No documents in this room yet'}
        viewMoreCount={Math.max(0, rows.length - SIDEBAR_PREVIEW_LIMIT)}
        viewMoreLabel={capped ? 'View More' : undefined}
        onViewMore={() => setListOpen(true)}
      >
        {loading ? (
          <DocumentsListSkeleton rows={2} />
        ) : (
          rows
            .slice(0, SIDEBAR_PREVIEW_LIMIT)
            .map((entry) => (
              <DocumentsRow
                key={entry.id}
                entry={entry}
                variant="sidebar"
                onClick={() => openDocument(entry)}
              />
            ))
        )}
      </SidebarSection.Root>

      {listOpen && (
        <DocumentsListModal
          isOpen
          onClose={() => setListOpen(false)}
          documents={rows}
          loading={loading}
          onOpenDocument={openDocument}
        />
      )}

      {viewerTarget && (
        <DocumentViewer
          key={`${viewerTarget.documentId}:${viewerTarget.expectVersion ?? 'latest'}`}
          isOpen={viewerOpen}
          onClose={() => setViewerOpen(false)}
          target={viewerTarget}
        />
      )}
    </>
  );
}

function DocumentsPanelError({ onRetry }: { onRetry: () => void }) {
  return (
    <section data-testid="documents-section-error">
      <SidebarSection.Header
        title="Documents"
        count={0}
        countLabel="—"
        icon={FileText}
        iconClassName="text-chatroom-text-muted"
      />
      <div className="flex items-start gap-2 p-3">
        <InlineFeedback
          feedback={{ id: 1, tone: 'error', message: 'Documents could not be loaded.' }}
          className="min-w-0 flex-1"
        />
        <button
          type="button"
          data-testid="documents-retry"
          className={DOCUMENT_RETRY_CONTROL}
          onClick={onRetry}
        >
          Retry
        </button>
      </div>
    </section>
  );
}
