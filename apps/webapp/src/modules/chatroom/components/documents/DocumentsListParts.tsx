'use client';

import { ChevronRight } from 'lucide-react';

import { DocumentKindBadge } from './DocumentKindBadge';
import { documentSurfaceLabel, type DocumentListEntry } from './documentPresentation';
import { formatTimestamp } from '../../utils/chatroomTimestamp';

import { cn } from '@/lib/utils';

/**
 * One document row: kind badge, derived label, author role, version, updated time.
 * A native button, so keyboard activation and focus come for free.
 */
export function DocumentsRow({
  entry,
  onClick,
  variant,
}: {
  entry: DocumentListEntry;
  onClick: () => void;
  variant: 'sidebar' | 'list';
}) {
  const label = documentSurfaceLabel(entry);
  return (
    <button
      type="button"
      data-testid={variant === 'sidebar' ? 'documents-sidebar-row' : 'documents-list-row'}
      data-document-id={entry.id}
      onClick={onClick}
      className={cn(
        'flex w-full min-w-0 items-start gap-2 border-b border-chatroom-border text-left transition-colors',
        'hover:bg-chatroom-bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-chatroom-accent',
        variant === 'sidebar' ? 'px-3 py-2 last:border-b-0' : 'gap-3 px-4 py-3'
      )}
    >
      <DocumentKindBadge kind={entry.kind} className="mt-0.5 shrink-0" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          data-testid="documents-row-label"
          title={label}
          className={cn(
            'truncate font-bold text-chatroom-text-primary',
            variant === 'sidebar' ? 'text-xs' : 'text-sm'
          )}
        >
          {label}
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 font-mono text-[10px] tabular-nums text-chatroom-text-muted">
          <span className="min-w-0 truncate">{entry.ownerRole}</span>
          <span aria-hidden="true">·</span>
          <span className="shrink-0">v{entry.version}</span>
          <span aria-hidden="true">·</span>
          <span className="min-w-0 truncate">{formatTimestamp(entry.createdAt)}</span>
        </span>
      </span>
      <ChevronRight
        size={14}
        aria-hidden="true"
        className="mt-1 shrink-0 text-chatroom-text-muted"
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
            className="flex min-h-12 items-start gap-2 border-b border-chatroom-border px-3 py-2"
          >
            <div
              className="mt-0.5 h-4 w-10 shrink-0 bg-chatroom-text-muted/30 animate-pulse motion-reduce:animate-none"
              style={{ animationDelay: `${index * 150}ms` }}
            />
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <div
                className="h-3 bg-chatroom-text-muted/30 animate-pulse motion-reduce:animate-none"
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
