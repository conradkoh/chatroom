'use client';

import { FileText } from 'lucide-react';
import { useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react';

import { DOCUMENTS_LIST_LIMIT, type DocumentListEntry } from './documentPresentation';
import { DocumentsListSkeleton, DocumentsRow } from './DocumentsListParts';
import { DOCUMENT_NOTICE_ACTION } from './documentStyles';

import { InlineFeedback } from '@/components/inline-feedback';

export interface DocumentsViewListProps {
  documents: DocumentListEntry[];
  loading: boolean;
  selectedGroupId: string | null;
  newCount: number;
  /** Bumped by the strip's `Show newest`; every mounted list scrolls its own element to the top. */
  scrollToTopToken: number;
  onSelect: (entry: DocumentListEntry) => void;
  onShowNewest: () => void;
  onDismissNew: () => void;
}

// One component owns the loading/empty/rows states, the capped footer and the strip.
// fallow-ignore-next-line complexity
export function DocumentsViewList({
  documents,
  loading,
  selectedGroupId,
  newCount,
  scrollToTopToken,
  onSelect,
  onShowNewest,
  onDismissNew,
}: DocumentsViewListProps) {
  const capped = documents.length >= DOCUMENTS_LIST_LIMIT;
  // Each mounted list owns its scroll element, so `Show newest` moves the pane the user can
  // see; the CSS-hidden copy scrolling too is harmless and keeps this branch-agnostic.
  const scrollRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [scrollToTopToken]);

  // Arrow keys move focus and the selection together; Home/End jump to the ends.
  // fallow-ignore-next-line complexity
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-testid="documents-row"]')
    );
    if (buttons.length === 0) return;
    const current = buttons.findIndex((button) => button === document.activeElement);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? buttons.length - 1
          : event.key === 'ArrowDown'
            ? Math.min(buttons.length - 1, current < 0 ? 0 : current + 1)
            : Math.max(0, current < 0 ? 0 : current - 1);
    event.preventDefault();
    buttons[next]?.focus();
    const entry = documents[next];
    if (entry) onSelect(entry);
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      {newCount > 0 && !loading && (
        <div
          data-testid="documents-new-strip"
          className="flex shrink-0 flex-wrap items-start gap-2 border-b border-chatroom-border px-3 py-2"
        >
          <InlineFeedback
            feedback={{
              id: newCount,
              tone: 'info',
              message: `${newCount} ${newCount === 1 ? 'document' : 'documents'} updated since you last looked`,
            }}
            onDismiss={onDismissNew}
            className="min-w-0 flex-1"
          />
          <button type="button" className={DOCUMENT_NOTICE_ACTION} onClick={onShowNewest}>
            Show newest
          </button>
        </div>
      )}

      <div
        ref={scrollRef}
        data-testid="documents-list"
        className="min-h-0 flex-1 overflow-y-auto"
        onKeyDown={handleKeyDown}
      >
        {loading ? (
          <DocumentsListSkeleton rows={8} />
        ) : documents.length === 0 ? (
          <div
            data-testid="documents-view-empty"
            className="flex h-full flex-col items-center justify-center gap-2 px-6 py-16 text-center"
          >
            <FileText size={32} aria-hidden className="text-chatroom-text-muted opacity-40" />
            <p className="text-sm text-chatroom-text-muted">No documents in this room yet</p>
            <p className="text-xs text-chatroom-text-muted">
              Published documents appear here, newest first.
            </p>
          </div>
        ) : (
          documents.map((entry) => (
            <DocumentsRow
              key={entry.id}
              entry={entry}
              isSelected={entry.groupId === selectedGroupId}
              onClick={() => onSelect(entry)}
            />
          ))
        )}

        {!loading && capped && (
          <p
            data-testid="documents-capped-note"
            className="px-4 py-2 text-[10px] text-chatroom-text-muted"
          >
            Showing the 100 most recent documents.
          </p>
        )}
      </div>
    </div>
  );
}
