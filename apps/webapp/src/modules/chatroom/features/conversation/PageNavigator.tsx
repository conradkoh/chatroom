'use client';

import { ArrowLeft, ArrowRight } from 'lucide-react';

import { getPageLabel, type PageKind } from './pageKind';

import { cn } from '@/lib/utils';

const navButtonClass = cn(
  'rounded-none shrink-0 flex items-center gap-1 h-7 md:h-9 px-2 md:px-2.5',
  'bg-chatroom-accent text-chatroom-text-on-accent',
  'disabled:opacity-50 disabled:cursor-not-allowed',
  'disabled:bg-chatroom-bg-tertiary disabled:text-chatroom-text-muted',
  'dark:disabled:bg-chatroom-bg-secondary dark:disabled:text-chatroom-text-muted'
);

const navLabelClass = 'text-[10px] font-bold uppercase tracking-wide leading-none';

const jumpButtonBaseClass =
  'flex-1 min-w-0 rounded-none h-7 md:h-9 px-2 text-[10px] md:text-xs font-bold uppercase tracking-wide leading-none';

/** Enabled only when the view is not already on the latest page. */
function getJumpButtonClass(isOnLatestPage: boolean): string {
  return cn(
    jumpButtonBaseClass,
    isOnLatestPage
      ? 'bg-chatroom-bg-tertiary text-chatroom-text-muted cursor-not-allowed opacity-50 dark:bg-chatroom-bg-secondary'
      : 'bg-chatroom-accent text-chatroom-text-on-accent hover:bg-chatroom-accent/90'
  );
}

export function PageNavigator({
  hasPrevPage,
  hasNextPage,
  isOnLatestPage,
  pageKind,
  isLoading = false,
  onPrev,
  onNext,
  onJumpToLatest,
}: {
  hasPrevPage: boolean;
  hasNextPage: boolean;
  isOnLatestPage: boolean;
  /** Names the selected page. `'none'` = empty chatroom or the session window has not resolved. */
  pageKind: PageKind;
  isLoading?: boolean;
  onPrev: () => void;
  onNext: () => void;
  onJumpToLatest: () => void;
}) {
  return (
    <div
      className="shrink-0 flex flex-col border-b-2 border-chatroom-border-strong bg-chatroom-bg-surface"
      data-testid="conversation-page-navigator"
    >
      <div className="flex items-center gap-2 px-3 py-1 md:py-2">
        <button
          type="button"
          className={navButtonClass}
          onClick={onPrev}
          disabled={isLoading || !hasPrevPage}
          aria-label="Previous session page"
        >
          <ArrowLeft className="h-3.5 w-3.5 md:h-3.5 md:w-3.5" strokeWidth={2.5} />
          <span className={navLabelClass}>Prev</span>
        </button>
        <button
          type="button"
          className={getJumpButtonClass(isOnLatestPage)}
          onClick={onJumpToLatest}
          disabled={isLoading || isOnLatestPage}
          aria-label="Jump to latest session page"
        >
          Jump to latest
        </button>
        <button
          type="button"
          className={navButtonClass}
          onClick={onNext}
          disabled={isLoading || !hasNextPage}
          aria-label="Next session page"
        >
          <span className={navLabelClass}>Next</span>
          <ArrowRight className="h-3.5 w-3.5 md:h-3.5 md:w-3.5" strokeWidth={2.5} />
        </button>
      </div>
      <div
        className="flex items-center h-6 md:h-7 px-3 border-t border-chatroom-border min-w-0"
        data-testid="conversation-page-label"
      >
        <span
          className={cn(
            navLabelClass,
            'min-w-0 truncate whitespace-nowrap text-chatroom-text-muted'
          )}
        >
          {getPageLabel(pageKind)}
        </span>
      </div>
    </div>
  );
}
