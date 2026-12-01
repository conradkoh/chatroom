'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { FileText } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { isValidTwoPaneLayout } from '../../hooks/twoPaneLayout';
import { usePersistedState } from '../../hooks/usePersistedState';
import { ErrorBoundary } from '../ErrorBoundary';
import { DOCUMENTS_LIST_LIMIT, type DocumentListEntry } from './documentPresentation';
import { DOCUMENT_RETRY_CONTROL } from './documentStyles';
import { DocumentsViewDetail } from './DocumentsViewDetail';
import { DocumentsViewList } from './DocumentsViewList';

import { InlineFeedback } from '@/components/inline-feedback';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';

const DOCUMENTS_LAYOUT_KEY = 'webapp:documentsViewSizes';
const DOCUMENTS_DEFAULT_LAYOUT: readonly number[] = [32, 68] as const;

/**
 * The room's documents surface: every generated document, newest first, read inline.
 * The failure boundary is local, so a broken read never takes the room down.
 */
export function DocumentsView({ chatroomId }: { chatroomId: Id<'chatroom_rooms'> }) {
  const [attempt, setAttempt] = useState(0);
  return (
    <ErrorBoundary
      resetKey={`${chatroomId}:${attempt}`}
      fallback={<DocumentsViewError onRetry={() => setAttempt((value) => value + 1)} />}
    >
      <DocumentsViewContent chatroomId={chatroomId} />
    </ErrorBoundary>
  );
}

function DocumentsViewHeader({ countLabel }: { countLabel: string }) {
  return (
    <header className="flex shrink-0 flex-wrap items-center gap-2 border-b-2 border-chatroom-border px-3 py-2">
      <h2 className="flex min-w-0 items-center gap-2 text-[10px] font-bold uppercase tracking-widest text-chatroom-text-muted">
        <FileText size={14} aria-hidden />
        <span data-testid="documents-view-count" className="truncate">
          Documents · {countLabel}
        </span>
      </h2>
      <div className="flex-1" />
      <span className="shrink-0 font-mono text-[10px] uppercase tracking-widest text-chatroom-text-muted">
        Newest first
      </span>
    </header>
  );
}

// fallow-ignore-next-line complexity
function DocumentsViewContent({ chatroomId }: { chatroomId: Id<'chatroom_rooms'> }) {
  const documents = useSessionQuery(api.documents.list, {
    chatroomId,
    limit: DOCUMENTS_LIST_LIMIT,
  }) as DocumentListEntry[] | undefined;
  const loading = documents === undefined;
  const rows = documents ?? [];
  const capped = rows.length >= DOCUMENTS_LIST_LIMIT;

  // Selection is the document's version *group*, not the row id: a revise retires the old row
  // and inserts a new one, so an id-selected reader would close itself on every revision.
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const selectedEntry = rows.find((row) => row.groupId === selectedGroupId) ?? null;

  // The newest `createdAt` already shown here; anything newer arrived while the reader was open.
  const latestCreatedAt = rows.reduce((latest, row) => Math.max(latest, row.createdAt), 0);
  const [seenLatestCreatedAt, setSeenLatestCreatedAt] = useState<number | null>(null);
  useEffect(() => {
    // The baseline is captured once, from the first resolved read, and never re-derived: a
    // publish must be able to sit above it or the strip could never show. It cannot be computed
    // during render because the first render is loading, and it must not follow
    // `latestCreatedAt` because that is exactly what a later publish moves.
    // eslint-disable-next-line react-you-might-not-need-an-effect/no-event-handler -- mount-time baseline capture, not an event handler
    if (loading || seenLatestCreatedAt !== null) return;
    // eslint-disable-next-line react-you-might-not-need-an-effect/no-chain-state-updates, react-you-might-not-need-an-effect/no-derived-state -- a frozen baseline, deliberately not derived from the live `latestCreatedAt`
    setSeenLatestCreatedAt(latestCreatedAt);
  }, [loading, latestCreatedAt, seenLatestCreatedAt]);
  const baseline = seenLatestCreatedAt ?? latestCreatedAt;
  const newCount = loading ? 0 : rows.filter((row) => row.createdAt > baseline).length;

  const [sizes, setSizes] = usePersistedState<number[]>(
    DOCUMENTS_LAYOUT_KEY,
    [...DOCUMENTS_DEFAULT_LAYOUT],
    { validate: isValidTwoPaneLayout }
  );
  const handleLayoutChanged = useCallback(
    (layout: { [id: string]: number }) => {
      const next = [layout['documents-list'] ?? sizes[0], layout['documents-detail'] ?? sizes[1]];
      if (isValidTwoPaneLayout(next)) setSizes(next);
    },
    [setSizes, sizes]
  );

  const handleSelect = useCallback((entry: DocumentListEntry) => {
    setSelectedGroupId(entry.groupId);
  }, []);
  const acknowledgeNew = useCallback(
    () => setSeenLatestCreatedAt(latestCreatedAt),
    [latestCreatedAt]
  );
  // One token per `Show newest`: each mounted list owns its scroll element and reacts itself.
  const [scrollToTopToken, setScrollToTopToken] = useState(0);
  const handleShowNewest = useCallback(() => {
    acknowledgeNew();
    setScrollToTopToken((token) => token + 1);
  }, [acknowledgeNew]);

  const countLabel = loading ? '…' : capped ? `${DOCUMENTS_LIST_LIMIT}+` : String(rows.length);

  const list = (
    <DocumentsViewList
      documents={rows}
      loading={loading}
      selectedGroupId={selectedGroupId}
      newCount={newCount}
      scrollToTopToken={scrollToTopToken}
      onSelect={handleSelect}
      onShowNewest={handleShowNewest}
      onDismissNew={acknowledgeNew}
    />
  );
  // Both branches stay mounted (the `@md` container queries hide one), so each owns its own
  // panes and scroll elements; nothing is shared across the boundary.
  const detail = (
    <DocumentsViewDetail
      chatroomId={chatroomId}
      entry={selectedEntry}
      onBack={() => setSelectedGroupId(null)}
    />
  );

  return (
    <div data-testid="documents-view" className="flex h-full min-h-0 flex-col overflow-hidden">
      <DocumentsViewHeader countLabel={countLabel} />
      {/* Layout follows this pane's own width (the main area), not the viewport. */}
      <div className="@container flex min-h-0 flex-1 flex-col">
        <div data-testid="documents-split" className="hidden @md:flex flex-1 overflow-hidden">
          <ResizablePanelGroup className="flex-1" onLayoutChanged={handleLayoutChanged}>
            <ResizablePanel id="documents-list" defaultSize={sizes[0]} minSize={22}>
              {list}
            </ResizablePanel>
            <ResizableHandle />
            <ResizablePanel id="documents-detail" defaultSize={sizes[1]} minSize={30}>
              {detail}
            </ResizablePanel>
          </ResizablePanelGroup>
        </div>
        <div data-testid="documents-single" className="flex @md:hidden flex-1 overflow-hidden">
          {selectedEntry ? detail : list}
        </div>
      </div>
    </div>
  );
}

function DocumentsViewError({ onRetry }: { onRetry: () => void }) {
  return (
    <div data-testid="documents-view" className="flex h-full min-h-0 flex-col overflow-hidden">
      <DocumentsViewHeader countLabel="—" />
      <div
        data-testid="documents-view-error"
        className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-16"
      >
        <InlineFeedback
          feedback={{ id: 1, tone: 'error', message: 'Documents could not be loaded.' }}
          className="w-full max-w-md"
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
    </div>
  );
}
