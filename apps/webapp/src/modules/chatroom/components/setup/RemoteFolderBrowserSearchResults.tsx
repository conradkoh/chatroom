'use client';

import { ChevronRight, Folder } from 'lucide-react';
import { useRef, useState, type KeyboardEvent } from 'react';

import { resultCreatedLabel, resultModifiedLabel } from './remoteFolderBrowserCopy';
import {
  LIST_PROGRESS_CLASS_NAME,
  LIST_PROGRESS_TEST_ID,
  LIST_ROW_BASE_CLASS_NAME,
  ROW_NAVIGATION,
} from './RemoteFolderBrowserList';

import type {
  RemoteFolderBrowserState,
  RemoteFolderSearchResult,
} from '@/hooks/useRemoteFolderBrowser';

const RESULT_ROW_CLASS_NAME = `${LIST_ROW_BASE_CLASS_NAME} min-h-[4.25rem] items-start py-2 sm:min-h-[3.5rem]`;

function ResultRow({
  result,
  active,
  buttonRef,
  onActivate,
}: {
  result: RemoteFolderSearchResult;
  active: boolean;
  buttonRef: (node: HTMLButtonElement | null) => void;
  onActivate: (path: string) => void;
}) {
  return (
    <li>
      <button
        type="button"
        ref={buttonRef}
        data-path={result.path}
        tabIndex={active ? 0 : -1}
        title={result.path}
        onClick={() => onActivate(result.path)}
        className={RESULT_ROW_CLASS_NAME}
      >
        <Folder size={16} aria-hidden className="mt-0.5 shrink-0 text-chatroom-accent" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="min-w-0 truncate font-mono text-[13px] text-chatroom-text-primary">
            {result.name}
          </span>
          <span className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-2">
            <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-chatroom-text-muted">
              {result.parentPath ?? '/'}
            </span>
            <span className="flex shrink-0 items-center gap-3 font-mono text-[10px] tabular-nums text-chatroom-text-muted sm:gap-2">
              <span>{resultCreatedLabel(result.createdAt)}</span>
              <span>{resultModifiedLabel(result.modifiedAt)}</span>
            </span>
          </span>
        </span>
        <ChevronRight
          size={14}
          aria-hidden
          className="mt-0.5 shrink-0 text-chatroom-text-muted group-hover:text-chatroom-text-primary"
        />
      </button>
    </li>
  );
}

/**
 * The ranked search result rows with roving focus. The rows come from the backend in its ranked
 * order and are never sorted or re-ranked here. Only folders reach this list.
 */
// fallow-ignore-next-line complexity
export function RemoteFolderBrowserSearchResults({
  browser,
}: {
  browser: RemoteFolderBrowserState;
}) {
  const { search } = browser;
  // The roving index belongs to one query and root, so a new search starts at the first row.
  const stateKey = `${search.query}\u0000${search.rootPath ?? ''}`;
  const [activeRow, setActiveRow] = useState({ key: stateKey, index: 0 });
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const searching = search.phase === 'searching';

  if (search.results.length === 0) return null;
  const last = search.results.length - 1;
  // Clamp so a shorter replacement result set still gives exactly one row tabIndex 0.
  const activeIndex = activeRow.key === stateKey ? Math.min(activeRow.index, last) : 0;

  const handleKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.altKey) return;
    const move = ROW_NAVIGATION.get(event.key);
    if (!move) return;
    event.preventDefault();
    const next = move(activeIndex, last);
    setActiveRow({ key: stateKey, index: next });
    rowRefs.current[next]?.focus();
  };

  return (
    <ul
      role="list"
      aria-label={`Folder matches for ${search.query}`}
      aria-busy={searching}
      onKeyDown={handleKeyDown}
      className="relative h-full"
    >
      {searching && (
        <li
          aria-hidden="true"
          data-testid={LIST_PROGRESS_TEST_ID}
          className={LIST_PROGRESS_CLASS_NAME}
        />
      )}
      {search.results.map((result, index) => (
        <ResultRow
          key={result.path}
          result={result}
          active={index === activeIndex}
          buttonRef={(node) => {
            rowRefs.current[index] = node;
          }}
          onActivate={browser.activateResult}
        />
      ))}
    </ul>
  );
}
