'use client';

import { ChevronRight } from 'lucide-react';

import { DocumentKindBadge } from './DocumentKindBadge';
import { documentSurfaceLabel, type DocumentListEntry } from './documentPresentation';
import { formatTimestamp } from '../../utils/chatroomTimestamp';

import { cn } from '@/lib/utils';

/**
 * One document row: kind badge, derived label, author role, version, updated time.
 * A native button, so keyboard activation and focus come for free. `aria-current` exposes
 * the selection without moving focus.
 */
// One row composes badge, label, metadata and selection state; no branch is removable.
// fallow-ignore-next-line complexity
export function DocumentsRow({
  entry,
  onClick,
  isSelected = false,
}: {
  entry: DocumentListEntry;
  onClick: () => void;
  isSelected?: boolean;
}) {
  const label = documentSurfaceLabel(entry);
  return (
    <button
      type="button"
      data-testid="documents-row"
      data-document-id={entry.id}
      data-selected={isSelected ? 'true' : undefined}
      aria-current={isSelected ? 'true' : undefined}
      onClick={onClick}
      className={cn(
        'flex w-full min-w-0 items-start gap-3 border-b border-l-2 border-chatroom-border px-4 py-3 text-left transition-colors',
        'hover:bg-chatroom-bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-chatroom-accent',
        isSelected ? 'border-l-chatroom-accent bg-chatroom-bg-hover' : 'border-l-transparent'
      )}
    >
      <DocumentKindBadge kind={entry.kind} className="mt-0.5 shrink-0" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          data-testid="documents-row-label"
          title={label}
          className="truncate text-sm font-bold text-chatroom-text-primary"
        >
          {label}
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 font-mono text-[10px] tabular-nums text-chatroom-text-muted">
          <span className="min-w-0 truncate" title={entry.ownerRole}>
            {entry.ownerRole}
          </span>
          <span aria-hidden="true">·</span>
          <span className="shrink-0">v{entry.version}</span>
          <span aria-hidden="true">·</span>
          <span className="shrink-0">{formatTimestamp(entry.createdAt)}</span>
        </span>
      </span>
      <ChevronRight
        size={14}
        aria-hidden="true"
        className={cn(
          'mt-1 shrink-0',
          isSelected ? 'text-chatroom-accent' : 'text-chatroom-text-muted'
        )}
      />
    </button>
  );
}

/** Theme-compliant skeleton mirroring the loaded row's box model. */
export function DocumentsListSkeleton({ rows }: { rows: number }) {
  return (
    <div role="status" aria-label="Loading documents" aria-busy="true">
      <div aria-hidden="true">
        {Array.from({ length: rows }, (_, index) => (
          <div
            key={index}
            className="flex min-h-12 items-start gap-3 border-b border-chatroom-border px-4 py-3"
          >
            <div
              className="mt-0.5 h-4 w-10 shrink-0 bg-chatroom-text-muted/30 animate-pulse motion-reduce:animate-none"
              style={{ animationDelay: `${index * 150}ms` }}
            />
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <div
                className="h-3.5 bg-chatroom-text-muted/30 animate-pulse motion-reduce:animate-none"
                style={{ width: `${55 + index * 7}%`, animationDelay: `${index * 150}ms` }}
              />
              <div
                className="h-2.5 w-2/3 bg-chatroom-text-muted/30 animate-pulse motion-reduce:animate-none"
                style={{ animationDelay: `${index * 150 + 75}ms` }}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
